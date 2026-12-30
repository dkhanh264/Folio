use super::neural::matches_hash;
use super::{
    neural::{ZERO_TTS, file_hash},
    zero_tts,
};
use crate::model::VieNeuModel;
use crate::model::{ErrorCode, LibraryError, LibraryResult, SpeechVoice};
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
#[cfg(any(windows, target_os = "linux"))]
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
#[cfg(windows)]
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;

pub struct VoicePacks {
    root: PathBuf,
    install: Mutex<()>,
    runtime: zero_tts::Runtime,
}

const ZERO_MANIFEST: &str = include_str!("../../zero-tts/model.json");
const ZERO_INTEGRITY: &str = "folio-verified-model.json";
const ZERO_QUANTIZED: [&str; 3] = [
    "onnx/local_frame_decode.onnx",
    "onnx/prefix_step.onnx",
    "onnx/text_encoder.onnx",
];

#[derive(Deserialize, Serialize, Debug, PartialEq, Eq)]
struct ModelFile {
    path: String,
    bytes: u64,
    sha256: String,
}

#[derive(Deserialize, Serialize)]
struct ModelManifest {
    revision: String,
    files: Vec<ModelFile>,
}

#[derive(Deserialize)]
struct ImportedVoice {
    name: String,
    language: String,
}

fn zero_manifest() -> ModelManifest {
    serde_json::from_str(ZERO_MANIFEST).expect("embedded ZeroTTS manifest")
}

#[derive(Deserialize)]
struct Int8Source {
    repo: String,
    revision: String,
    files: std::collections::HashMap<String, QuantizedFile>,
}

#[derive(Deserialize)]
struct QuantizedFile {
    bytes: u64,
    sha256: String,
}

static INT8: std::sync::LazyLock<Int8Source> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../zero-tts/int8.json")).expect("embedded INT8 manifest")
});

fn zero_download(key: &str) -> ModelManifest {
    let mut manifest = zero_manifest();
    let prefix = format!("voices/{key}/");
    manifest
        .files
        .retain(|file| !file.path.starts_with("voices/") || file.path.starts_with(&prefix));
    for file in &mut manifest.files {
        if let Some(pinned) = INT8.files.get(&file.path) {
            file.bytes = pinned.bytes;
            file.sha256.clone_from(&pinned.sha256);
        }
    }
    manifest
}

fn preset_manifest(key: &str) -> ModelManifest {
    let mut manifest = zero_manifest();
    let prefix = format!("voices/{key}/");
    manifest
        .files
        .retain(|entry| entry.path.starts_with(&prefix));
    manifest
}

impl VoicePacks {
    pub fn new(data: PathBuf, runtime: zero_tts::Runtime) -> Self {
        Self {
            root: data.join("voices"),
            install: Mutex::new(()),
            runtime,
        }
    }

    pub fn runtime(&self) -> &zero_tts::Runtime {
        &self.runtime
    }

    pub fn zero_tts(&self) -> PathBuf {
        self.root.join("zero-tts-int8-v1")
    }

    pub fn imported_root(&self) -> PathBuf {
        self.root.join("zero-tts-imported")
    }

    pub fn imported_voice(&self, key: &str) -> Option<SpeechVoice> {
        let hash = key.strip_prefix("custom-")?;
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return None;
        }
        let folder = self.imported_root().join(key);
        if !folder.join("voice.npy").is_file() {
            return None;
        }
        let meta = folder.join("meta.json");
        if fs::metadata(&meta).ok()?.len() > 4096 {
            return None;
        }
        let voice: ImportedVoice = serde_json::from_slice(&fs::read(meta).ok()?).ok()?;
        Some(SpeechVoice {
            id: format!("{ZERO_TTS}{key}"),
            name: voice.name,
            language: voice.language,
        })
    }

    pub fn imported_voices(&self) -> Vec<SpeechVoice> {
        let Ok(entries) = fs::read_dir(self.imported_root()) else {
            return Vec::new();
        };
        let mut voices: Vec<_> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| self.imported_voice(entry.file_name().to_str()?))
            .collect();
        voices.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
        voices
    }

    pub fn import_voice(&self, archive: &Path) -> LibraryResult<SpeechVoice> {
        let _install = self.install.lock().map_err(import_error)?;
        let model = self.zero_tts();
        verify_zero_tts(&model)
            .map_err(|detail| LibraryError::new(ErrorCode::ZeroTtsUnavailable, detail))?;
        let root = self.imported_root();
        fs::create_dir_all(&root).map_err(import_error)?;
        let staging = tempfile::Builder::new()
            .prefix(".import-")
            .tempdir_in(&root)
            .map_err(import_error)?;
        let folder = staging.path().join("voice");
        fs::create_dir(&folder).map_err(import_error)?;
        self.runtime.stage_voice(&model, archive, &folder)?;
        let hash = file_hash(&folder.join("voice.npy")).map_err(import_error)?;
        let key = format!("custom-{hash}");
        if let Some(voice) = self.imported_voice(&key) {
            return Ok(voice);
        }
        fs::rename(folder, root.join(&key)).map_err(import_error)?;
        self.imported_voice(&key)
            .ok_or_else(|| import_error("Cannot load the imported ZeroTTS voice"))
    }

    pub fn preset_size(&self, key: &str, ready: bool) -> Option<u64> {
        let files = preset_manifest(key).files;
        let base = self.zero_tts();
        if ready
            && !files.is_empty()
            && [base, self.imported_root()].iter().any(|root| {
                files
                    .iter()
                    .all(|file| matches_hash(&root.join(&file.path), &file.sha256).unwrap_or(false))
            })
        {
            return None;
        }
        let missing = if ready {
            files
        } else {
            zero_download(key).files
        };
        Some(missing.iter().map(|file| file.bytes).sum())
    }

    pub fn install_preset(&self, key: &str, report: impl Fn(u8)) -> LibraryResult<()> {
        let _install = self.install.lock().map_err(download_error)?;
        let manifest = preset_manifest(key);
        if manifest.files.is_empty() {
            return Err(download_error("Unknown voice"));
        }
        let ready = verify_zero_tts(&self.zero_tts()).is_ok();
        let Some(bytes) = self.preset_size(key, ready) else {
            return Ok(());
        };
        let mut progress = byte_progress(bytes, report);
        if !ready {
            return self.install_zero(key, &mut progress);
        }
        let stage = self.staging()?;
        download_manifest(
            "zeroweight-ai/ZeroTTS",
            &manifest,
            stage.path(),
            &mut progress,
        )?;
        let voices = self.imported_root().join("voices");
        fs::create_dir_all(&voices).map_err(download_error)?;
        let folder = stage.path().join("voices").join(key);
        publish_pack(stage, &folder, &voices.join(key))
    }

    fn install_zero(&self, key: &str, progress: &mut dyn FnMut(u64)) -> LibraryResult<()> {
        let target = self.zero_tts();
        let stage = self.staging()?;
        let folder = stage.path().join("zero-tts");
        let manifest = zero_download(key);
        download_manifest("zeroweight-ai/ZeroTTS", &manifest, &folder, progress)?;
        fs::write(
            folder.join("LICENSE"),
            include_str!("../../zero-tts/LICENSE"),
        )
        .map_err(download_error)?;
        fs::write(folder.join("NOTICE"), include_str!("../../zero-tts/NOTICE"))
            .map_err(download_error)?;
        let licenses = folder.join("LICENSES");
        fs::create_dir_all(&licenses).map_err(download_error)?;
        fs::write(
            licenses.join("MOSS-Audio-Tokenizer-Apache-2.0.txt"),
            include_str!("../../zero-tts/MOSS-Apache-2.0.txt"),
        )
        .map_err(download_error)?;
        let integrity = serde_json::to_vec(&manifest).map_err(download_error)?;
        fs::write(folder.join(ZERO_INTEGRITY), integrity).map_err(download_error)?;
        verify_zero_tts(&folder).map_err(download_error)?;
        publish_pack(stage, &folder, &target)
    }

    pub fn vieneu(&self, model: VieNeuModel) -> PathBuf {
        self.root.join(format!("vieneu-{}", model.mode()))
    }

    pub fn install_vieneu(
        &self,
        model: VieNeuModel,
        name: &str,
        report: impl Fn(u8),
    ) -> LibraryResult<()> {
        let _install = self.install.lock().map_err(download_error)?;
        let installed = self.vieneu(model);
        if verify_vieneu(model, &installed).is_ok() {
            return enable_preset(&installed, name);
        }
        // Repairs always go to user data, never to the packaged assets.
        let target = self.root.join(format!("vieneu-{}", model.mode()));
        let stage = self.staging()?;
        let folder = stage.path().join("model");
        let mut progress = byte_progress(shared_bytes(model), report);
        for repo in vieneu_repos(model) {
            let destination = repo.directory(&folder);
            download_manifest(&repo.repo, &repo.manifest, &destination, &mut progress)?;
            if let Some(cache) = repo.cache(&folder) {
                let refs = cache.join("refs");
                fs::create_dir_all(&refs).map_err(download_error)?;
                fs::write(refs.join("main"), &repo.manifest.revision).map_err(download_error)?;
            }
        }
        #[cfg(target_os = "ios")]
        self.runtime
            .prepare_speakers(&folder, model)
            .map_err(download_error)?;
        fs::create_dir(folder.join("selected")).map_err(download_error)?;
        enable_preset(&folder, name)?;
        publish_pack(stage, &folder, &target)
    }

    fn staging(&self) -> LibraryResult<tempfile::TempDir> {
        fs::create_dir_all(&self.root).map_err(download_error)?;
        tempfile::Builder::new()
            .prefix(".folio-voice-")
            .tempdir_in(&self.root)
            .map_err(download_error)
    }
}

// The SDK already ships these speaker profiles. After the shared data is
// installed, enabling another profile costs no network traffic. Older
// installations with no selection directory retain all their voices.
fn enable_preset(root: &Path, name: &str) -> LibraryResult<()> {
    let selected = root.join("selected");
    if selected.is_dir() {
        fs::write(selected.join(name), []).map_err(download_error)?;
    }
    Ok(())
}

pub fn shared_bytes(model: VieNeuModel) -> u64 {
    vieneu_repos(model)
        .flat_map(|repo| repo.manifest.files)
        .map(|f| f.bytes)
        .sum()
}

#[derive(Deserialize)]
struct VieNeuRepo {
    repo: String,
    #[serde(flatten)]
    manifest: ModelManifest,
    #[serde(default)]
    hub_cache: bool,
}

impl VieNeuRepo {
    // The SDK accepts a local model directory and resolves the Turbo codec
    // through huggingface_hub's offline snapshots.
    fn cache(&self, root: &Path) -> Option<PathBuf> {
        self.hub_cache.then(|| {
            root.join("hub")
                .join(format!("models--{}", self.repo.replace('/', "--")))
        })
    }

    fn directory(&self, root: &Path) -> PathBuf {
        self.cache(root).map_or_else(
            || root.to_path_buf(),
            |cache| cache.join("snapshots").join(&self.manifest.revision),
        )
    }
}

fn vieneu_repos(model: VieNeuModel) -> impl Iterator<Item = VieNeuRepo> {
    let sources: &[&str] = match model {
        VieNeuModel::Turbo => &[
            include_str!("../../vieneu/turbo.json"),
            include_str!("../../vieneu/codec.json"),
        ],
        VieNeuModel::Nano => &[include_str!("../../vieneu/nano.json")],
    };
    sources.iter().map(|source| {
        let repo: VieNeuRepo = serde_json::from_str(source).expect("embedded VieNeu manifest");
        #[cfg(target_os = "ios")]
        let repo = mobile_repo(repo);
        repo
    })
}

#[cfg(target_os = "ios")]
fn mobile_repo(mut repo: VieNeuRepo) -> VieNeuRepo {
    repo.hub_cache = false;
    repo.manifest.files.retain(|file| {
        let name = &file.path;
        !name.contains("tokenizer_encode")
            && !name.contains("decode_full")
            && name != "constants.npz"
    });
    repo
}

fn local_asset(path: &str) -> &str {
    if cfg!(target_os = "ios") {
        path.strip_prefix("onnx_update/").unwrap_or(path)
    } else {
        path
    }
}

pub fn verify_vieneu(model: VieNeuModel, root: &Path) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    zero_tts::verify_speakers(root, model)?;
    for repo in vieneu_repos(model) {
        if let Some(cache) = repo.cache(root)
            && fs::read_to_string(cache.join("refs/main")).ok().as_ref()
                != Some(&repo.manifest.revision)
        {
            return Err("VieNeu codec revision mismatch".into());
        }
        let directory = repo.directory(root);
        for file in &repo.manifest.files {
            let path = directory.join(local_asset(&file.path));
            if fs::metadata(&path).map_err(|e| e.to_string())?.len() != file.bytes
                || !matches_hash(&path, &file.sha256).map_err(|e| e.to_string())?
            {
                return Err(format!("Invalid VieNeu asset {}", file.path));
            }
        }
    }
    Ok(())
}

fn byte_progress(total: u64, report: impl Fn(u8)) -> impl FnMut(u64) {
    let (mut bytes, mut last) = (0, 0);
    move |size| {
        bytes += size;
        // Reserve 100% for the integrity check and atomic installation.
        let percent = (bytes * 100 / total.max(1)).min(99) as u8;
        if percent > last {
            last = percent;
            report(percent);
        }
    }
}

fn download_manifest(
    repo: &str,
    manifest: &ModelManifest,
    folder: &Path,
    progress: &mut dyn FnMut(u64),
) -> LibraryResult<()> {
    for file in &manifest.files {
        let path = folder.join(local_asset(&file.path));
        fs::create_dir_all(path.parent().expect("model file parent")).map_err(download_error)?;
        let (repo, revision) =
            if repo == "zeroweight-ai/ZeroTTS" && INT8.files.contains_key(&file.path) {
                (INT8.repo.as_str(), &INT8.revision)
            } else {
                (repo, &manifest.revision)
            };
        let url = format!(
            "https://huggingface.co/{repo}/resolve/{revision}/{}",
            file.path
        );
        download_to(&url, &path, file.bytes, progress)?;
        if fs::metadata(&path).map_err(download_error)?.len() != file.bytes
            || !matches_hash(&path, &file.sha256).map_err(download_error)?
        {
            return Err(download_error(format!(
                "Checksum mismatch in {repo}: {}",
                file.path
            )));
        }
    }
    Ok(())
}

fn import_error(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::VoiceImportFailed, detail.to_string())
}

fn publish_pack(staging: tempfile::TempDir, extracted: &Path, target: &Path) -> LibraryResult<()> {
    let old = staging.path().join("previous");
    if target.exists() {
        fs::rename(target, &old).map_err(download_error)?;
    }
    if let Err(error) = fs::rename(extracted, target) {
        if old.exists()
            && let Err(restore) = fs::rename(old, target)
        {
            let retained = staging.keep();
            return Err(download_error(format!(
                "{error}. Restore failed: {restore}. Backup: {}",
                retained.display()
            )));
        }
        return Err(download_error(error));
    }
    Ok(())
}

#[cfg(any(windows, target_os = "linux"))]
fn download_to(
    url: &str,
    path: &Path,
    expected: u64,
    progress: &mut dyn FnMut(u64),
) -> LibraryResult<()> {
    let mut file = fs::File::create(path).map_err(download_error)?;
    let mut curl = curl_command()?
        .args([
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "15",
            "--max-time",
            "300",
            "--max-filesize",
            &expected.max(65536).to_string(),
        ])
        .arg(url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(download_error)?;
    let copy = (|| {
        let mut stream = curl
            .stdout
            .take()
            .expect("piped curl output")
            .take(expected + 1);
        let mut buffer = [0; 65536];
        loop {
            let size = stream.read(&mut buffer)?;
            if size == 0 {
                return Ok::<(), std::io::Error>(());
            }
            file.write_all(&buffer[..size])?;
            progress(size as u64);
        }
    })();
    if copy.is_err() {
        let _ = curl.kill();
    }
    let output = curl.wait_with_output().map_err(download_error)?;
    copy.map_err(download_error)?;
    if !output.status.success() {
        return Err(download_error(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

pub fn verify_zero_tts(root: &Path) -> Result<(), String> {
    let mut original = zero_manifest();
    let bytes = fs::read(root.join(ZERO_INTEGRITY)).map_err(|error| error.to_string())?;
    let installed: ModelManifest =
        serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if installed.files.len() != original.files.len() {
        // New packs include only the selected speaker. Older installs had all eight.
        let key = installed
            .files
            .iter()
            .find_map(|f| {
                f.path
                    .strip_prefix("voices/")?
                    .split_once('/')
                    .map(|(key, _)| key)
            })
            .ok_or("Missing ZeroTTS preset")?;
        let prefix = format!("voices/{key}/");
        original
            .files
            .retain(|file| !file.path.starts_with("voices/") || file.path.starts_with(&prefix));
    }
    if installed.revision != original.revision || installed.files.len() != original.files.len() {
        return Err("ZeroTTS package version mismatch".into());
    }
    for (entry, expected) in installed.files.iter().zip(&original.files) {
        if entry.path != expected.path
            || (!ZERO_QUANTIZED.contains(&entry.path.as_str()) && entry != expected)
            || (ZERO_QUANTIZED.contains(&entry.path.as_str()) && entry.bytes >= expected.bytes)
        {
            return Err("ZeroTTS manifest mismatch".into());
        }
        let path = root.join(&entry.path);
        if fs::metadata(&path)
            .map_err(|error| error.to_string())?
            .len()
            != entry.bytes
            || !matches_hash(&path, &entry.sha256).map_err(|error| error.to_string())?
        {
            return Err(format!("Invalid SHA-256 for ZeroTTS asset {}", entry.path));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn curl_command() -> LibraryResult<Command> {
    let mut path = [0; 512];
    let count = unsafe { GetSystemDirectoryW(Some(&mut path)) } as usize;
    if count == 0 || count >= path.len() {
        return Err(download_error("Cannot find the Windows system directory"));
    }
    let path = PathBuf::from(String::from_utf16_lossy(&path[..count]));
    let mut command = Command::new(path.join("curl.exe"));
    command.creation_flags(0x0800_0000);
    Ok(command)
}

#[cfg(target_os = "linux")]
fn curl_command() -> LibraryResult<Command> {
    option_env!("FOLIO_CURL")
        .map(Command::new)
        .ok_or_else(|| download_error("The Folio package is missing curl"))
}

#[cfg(target_os = "ios")]
fn download_to(
    url: &str,
    path: &Path,
    expected: u64,
    mut progress: &mut dyn FnMut(u64),
) -> LibraryResult<()> {
    use std::ffi::{CString, c_char, c_void};
    unsafe extern "C" {
        fn folio_download_voice(
            source: *const c_char,
            destination: *const c_char,
            bytes: u64,
            state: *mut c_void,
            progress: extern "C" fn(*mut c_void, u64),
        ) -> bool;
    }
    extern "C" fn update(state: *mut c_void, bytes: u64) {
        // SAFETY: the synchronous native bridge only calls back on this thread
        // during the lifetime of the mutable reference below.
        let report = unsafe { &mut *state.cast::<&mut dyn FnMut(u64)>() };
        report(bytes);
    }
    let source = CString::new(url).map_err(download_error)?;
    let target = CString::new(path.as_os_str().as_encoded_bytes()).map_err(download_error)?;
    let state = std::ptr::from_mut(&mut progress).cast();
    if !unsafe { folio_download_voice(source.as_ptr(), target.as_ptr(), expected, state, update) } {
        return Err(download_error("Cannot download voice assets"));
    }
    Ok(())
}

fn download_error(error: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::VoiceDownloadFailed, error.to_string())
}
