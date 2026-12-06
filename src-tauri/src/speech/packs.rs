use super::neural::matches_hash;
use crate::model::{ErrorCode, LibraryError, LibraryResult};
use std::{
    fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::Mutex,
};
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;

const ARCHIVE_FOLDER: &str = "vits-piper-vi_VN-vivos-x_low";
const ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-vi_VN-vivos-x_low.tar.bz2";
const ARCHIVE_SHA: &str = "bee4ce76bdf4cc82c17b451c40d6244c5e87d2e847703ab4986c3243c43f8a5d";
pub const VIVOS_MODEL: &str = "vi_VN-vivos-x_low.onnx";

const FILES: [(&str, &str); 3] = [
    (
        VIVOS_MODEL,
        "97c45f3826104d8ef8597ead5b280e6469a5eababd9da352cfd499076a112f11",
    ),
    (
        "tokens.txt",
        "42d1a69ed2b91a51928a711aa228ed9f3dc021c6d359a3e9c4f37eb1d20f80bd",
    ),
    (
        "MODEL_CARD",
        "175c37c171f7f4a66ee2e37546775cb366bd1e00d027d10b18918b5cc1484c86",
    ),
];

pub struct VoicePacks {
    root: PathBuf,
    install: Mutex<()>,
}

impl VoicePacks {
    pub fn new(data: PathBuf) -> Self {
        Self {
            root: data.join("voices"),
            install: Mutex::new(()),
        }
    }

    pub fn vivos(&self) -> PathBuf {
        self.root.join("piper-vivos-v1")
    }

    pub fn install_vivos(&self) -> LibraryResult<()> {
        let _install = self.install.lock().map_err(download_error)?;
        let target = self.vivos();
        if verify_vivos(&target).is_ok() {
            return Ok(());
        }
        fs::create_dir_all(&self.root).map_err(download_error)?;
        let staging = tempfile::Builder::new()
            .prefix(".folio-voice-")
            .tempdir_in(&self.root)
            .map_err(download_error)?;
        let archive = staging.path().join("vivos.tar.bz2");
        command_ok(
            system_tool("curl.exe")?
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
                    "180",
                    "--max-filesize",
                    "33409065",
                    "--output",
                ])
                .arg(&archive)
                .arg(ARCHIVE_URL)
                .output(),
        )?;
        if !matches_hash(&archive, ARCHIVE_SHA).map_err(download_error)? {
            return Err(download_error("VIVOS archive checksum mismatch"));
        }
        command_ok(
            system_tool("tar.exe")?
                .arg("-xf")
                .arg(&archive)
                .arg("-C")
                .arg(staging.path())
                .args(
                    FILES
                        .iter()
                        .map(|(name, _)| format!("{ARCHIVE_FOLDER}/{name}")),
                )
                .output(),
        )?;
        let extracted = staging.path().join(ARCHIVE_FOLDER);
        verify_vivos(&extracted).map_err(download_error)?;
        let old = staging.path().join("previous");
        if target.exists() {
            fs::rename(&target, &old).map_err(download_error)?;
        }
        if let Err(error) = fs::rename(&extracted, &target) {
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
}

pub fn verify_vivos(path: &Path) -> Result<(), String> {
    for (name, expected) in FILES {
        if !matches_hash(&path.join(name), expected).map_err(|err| err.to_string())? {
            return Err(format!("Invalid SHA-256 for VIVOS asset {name}"));
        }
    }
    Ok(())
}

fn system_tool(name: &str) -> LibraryResult<Command> {
    let mut path = [0; 512];
    let count = unsafe { GetSystemDirectoryW(Some(&mut path)) } as usize;
    if count == 0 || count >= path.len() {
        return Err(download_error("Cannot find the Windows system directory"));
    }
    let path = PathBuf::from(String::from_utf16_lossy(&path[..count]));
    let mut command = Command::new(path.join(name));
    command.creation_flags(0x0800_0000);
    Ok(command)
}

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
