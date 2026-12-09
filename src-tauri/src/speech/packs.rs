#[cfg(any(windows, target_os = "linux"))]
use super::neural::matches_hash;
use super::{
    neural::{ZERO_TTS, file_hash},
    zero_tts,
};
#[cfg(any(windows, target_os = "linux"))]
use crate::model::VieNeuModel;
use crate::model::{ErrorCode, LibraryError, LibraryResult, SpeechVoice};
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(any(windows, target_os = "linux"))]
use std::process::{Command, Output};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
#[cfg(windows)]
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;

pub struct VoicePacks {
    root: PathBuf,
    install: Mutex<()>,
    runtime: zero_tts::Runtime,
}

#[cfg(any(windows, target_os = "linux"))]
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

#[cfg(any(windows, target_os = "linux"))]
fn zero_manifest() -> ModelManifest {
    serde_json::from_str(ZERO_MANIFEST).expect("embedded ZeroTTS manifest")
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
        #[cfg(any(windows, target_os = "linux"))]
        return self.root.join("zero-tts-int8-v1");
        #[cfg(target_os = "ios")]
        self.runtime.model_path().to_path_buf()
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

    #[cfg(target_os = "ios")]
    pub fn install_zero_tts(&self) -> LibraryResult<()> {
        verify_zero_tts(&self.zero_tts()).map_err(download_error)
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub fn install_zero_tts(&self) -> LibraryResult<()> {
        let _install = self.install.lock().map_err(download_error)?;
        let target = self.zero_tts();
        if verify_zero_tts(&target).is_ok() {
            return Ok(());
        }
        let stage = self.staging()?;
        let folder = stage.path().join("zero-tts");
        let mut manifest = zero_manifest();
        download_manifest("zeroweight-ai/ZeroTTS", &manifest, &folder)?;
        self.runtime.quantize(&folder).map_err(download_error)?;
        for file in &mut manifest.files {
            if ZERO_QUANTIZED.contains(&file.path.as_str()) {
                let path = folder.join(&file.path);
                file.bytes = fs::metadata(&path).map_err(download_error)?.len();
                file.sha256 = file_hash(&path).map_err(download_error)?;
            }
        }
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

    #[cfg(any(windows, target_os = "linux"))]
    pub fn vieneu(&self, model: VieNeuModel) -> PathBuf {
        self.root.join(format!("vieneu-{}", model.mode()))
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub fn install_vieneu(&self, model: VieNeuModel) -> LibraryResult<()> {
        let _install = self.install.lock().map_err(download_error)?;
        let target = self.vieneu(model);
        if verify_vieneu(model, &target).is_ok() {
            return Ok(());
        }
        let stage = self.staging()?;
        let folder = stage.path().join("model");
        for repo in vieneu_repos(model) {
            let destination = repo.directory(&folder);
            download_manifest(&repo.repo, &repo.manifest, &destination)?;
            if let Some(cache) = repo.cache(&folder) {
                let refs = cache.join("refs");
                fs::create_dir_all(&refs).map_err(download_error)?;
                fs::write(refs.join("main"), &repo.manifest.revision).map_err(download_error)?;
            }
        }
        publish_pack(stage, &folder, &target)
    }

    #[cfg(any(windows, target_os = "linux"))]
    fn staging(&self) -> LibraryResult<tempfile::TempDir> {
        fs::create_dir_all(&self.root).map_err(download_error)?;
        tempfile::Builder::new()
            .prefix(".folio-voice-")
            .tempdir_in(&self.root)
            .map_err(download_error)
    }
}

#[cfg(any(windows, target_os = "linux"))]
#[derive(Deserialize)]
struct VieNeuRepo {
    repo: String,
    #[serde(flatten)]
    manifest: ModelManifest,
    #[serde(default)]
    hub_cache: bool,
}

#[cfg(any(windows, target_os = "linux"))]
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

#[cfg(any(windows, target_os = "linux"))]
fn vieneu_repos(model: VieNeuModel) -> impl Iterator<Item = VieNeuRepo> {
    let sources: &[&str] = match model {
        VieNeuModel::Turbo => &[
            include_str!("../../vieneu/turbo.json"),
            include_str!("../../vieneu/codec.json"),
        ],
        VieNeuModel::Nano => &[include_str!("../../vieneu/nano.json")],
    };
    sources
        .iter()
        .map(|source| serde_json::from_str(source).expect("embedded VieNeu manifest"))
}

#[cfg(any(windows, target_os = "linux"))]
pub fn verify_vieneu(model: VieNeuModel, root: &Path) -> Result<(), String> {
    for repo in vieneu_repos(model) {
        if let Some(cache) = repo.cache(root)
            && fs::read_to_string(cache.join("refs/main")).ok().as_ref()
                != Some(&repo.manifest.revision)
        {
            return Err("VieNeu codec revision mismatch".into());
        }
        let directory = repo.directory(root);
        for file in &repo.manifest.files {
            let path = directory.join(&file.path);
            if fs::metadata(&path).map_err(|e| e.to_string())?.len() != file.bytes
                || !matches_hash(&path, &file.sha256).map_err(|e| e.to_string())?
            {
                return Err(format!("Invalid VieNeu asset {}", file.path));
            }
        }
    }
    Ok(())
}

#[cfg(any(windows, target_os = "linux"))]
fn download_manifest(repo: &str, manifest: &ModelManifest, folder: &Path) -> LibraryResult<()> {
    for file in &manifest.files {
        let path = folder.join(&file.path);
        fs::create_dir_all(path.parent().expect("model file parent")).map_err(download_error)?;
        let url = format!(
            "https://huggingface.co/{repo}/resolve/{}/{}",
            manifest.revision, file.path
        );
        download_to(&url, &path, &file.bytes.to_string())?;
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

#[cfg(any(windows, target_os = "linux"))]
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
fn download_to(url: &str, path: &Path, max_bytes: &str) -> LibraryResult<()> {
    command_ok(
        curl_command()?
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
                max_bytes,
                "--output",
            ])
            .arg(path)
            .arg(url)
            .output(),
    )
}

#[cfg(any(windows, target_os = "linux"))]
pub fn verify_zero_tts(root: &Path) -> Result<(), String> {
    let original = zero_manifest();
    let bytes = fs::read(root.join(ZERO_INTEGRITY)).map_err(|error| error.to_string())?;
    let installed: ModelManifest =
        serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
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

#[cfg(target_os = "ios")]
pub fn verify_zero_tts(root: &Path) -> Result<(), String> {
    // Models are pre-verified during packaging and sealed in the signed app bundle.
    let manifest: ModelManifest = serde_json::from_slice(
        &fs::read(root.join(ZERO_INTEGRITY)).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    let original: ModelManifest = serde_json::from_str(include_str!("../../zero-tts/model.json"))
        .expect("embedded ZeroTTS manifest");
    if manifest.revision != original.revision || manifest.files.len() != original.files.len() {
        return Err("ZeroTTS package version mismatch".into());
    }
    for (entry, original) in manifest.files.iter().zip(&original.files) {
        let quantized = ZERO_QUANTIZED.contains(&entry.path.as_str());
        if entry.path != original.path
            || (!quantized && entry != original)
            || (quantized && (entry.bytes == 0 || entry.bytes >= original.bytes))
            || fs::metadata(root.join(&entry.path))
                .map_err(|error| error.to_string())?
                .len()
                != entry.bytes
        {
            return Err(format!("Invalid bundled ZeroTTS model file {}", entry.path));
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

#[cfg(any(windows, target_os = "linux"))]
fn command_ok(output: std::io::Result<Output>) -> LibraryResult<()> {
    let output = output.map_err(download_error)?;
    if !output.status.success() {
        return Err(download_error(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

fn download_error(error: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::VoiceDownloadFailed, error.to_string())
}
