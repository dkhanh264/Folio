//! Discover the current Drive for desktop mount at pick time, without
//! assuming a drive letter or reading the user's Drive account database.
use std::path::{Path, PathBuf};
use windows::{
    Win32::{
        Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW},
        System::WindowsProgramming::DRIVE_FIXED,
    },
    core::HSTRING,
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
};

fn configured_mounts() -> impl Iterator<Item = PathBuf> {
    [
        (
            HKEY_CURRENT_USER,
            r"Software\Google\DriveFS\Share",
            "MountPoint",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Policies\Google\DriveFS",
            "DefaultMountPoint",
        ),
        (
            HKEY_CURRENT_USER,
            r"Software\Google\DriveFS",
            "DefaultMountPoint",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Google\DriveFS",
            "DefaultMountPoint",
        ),
    ]
    .into_iter()
    .filter_map(|(hive, key, value)| {
        let location: String = RegKey::predef(hive)
            .open_subkey(key)
            .ok()?
            .get_value(value)
            .ok()?;
        local_path(&location)
    })
}

fn local_path(value: &str) -> Option<PathBuf> {
    let value = value.trim();
    let letter = value.as_bytes().first()?;
    if !letter.is_ascii_alphabetic() {
        return None;
    }
    if value.len() == 1 || (value.len() == 2 && value.ends_with(':')) {
        return Some(PathBuf::from(format!("{}:\\", *letter as char)));
    }
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

fn fixed_drive(path: &Path) -> bool {
    let Some(root) = path.ancestors().last() else {
        return false;
    };
    // Do not query disconnected network shares or removable media.
    unsafe { GetDriveTypeW(&HSTRING::from(root.as_os_str())) == DRIVE_FIXED }
}

fn google_volume(root: &Path) -> bool {
    let mut label = [0u16; 261];
    let mut fs = [0u16; 261];
    // Both output buffers are owned here and the API receives their lengths.
    let result = unsafe {
        GetVolumeInformationW(
            &HSTRING::from(root.as_os_str()),
            Some(&mut label),
            None,
            None,
            None,
            Some(&mut fs),
        )
    };
    if result.is_err() {
        return false;
    }
    let text = |s: &[u16]| {
        String::from_utf16_lossy(s.split(|c| *c == 0).next().unwrap_or_default())
            .to_ascii_lowercase()
    };
    let label = text(&label);
    label.starts_with("google drive") || text(&fs) == "drivefs"
}

fn picker_directory(root: &Path, identified: bool, configured: bool) -> Option<PathBuf> {
    let personal = ["My Drive", "Drive của tôi"]
        .into_iter()
        .map(|name| root.join(name))
        .find(|p| p.is_dir());
    if configured && personal.is_some() {
        return personal;
    }
    if identified || root.join(".shortcut-targets-by-id").is_dir() {
        // A localized mount may have different folder names. Its root also
        // gives access to shared drives, so it is a valid starting location.
        return personal.or_else(|| root.is_dir().then(|| root.to_owned()));
    }
    None
}

pub(super) fn find() -> Option<PathBuf> {
    for path in configured_mounts().filter(|p| fixed_drive(p)) {
        // A configured location can outlive the mount or be reused by another disk.
        if let Some(dir) = picker_directory(&path, false, true) {
            return Some(dir);
        }
    }
    let mask = unsafe { GetLogicalDrives() };
    (b'A'..=b'Z')
        .filter(|letter| mask & (1 << (*letter - b'A')) != 0)
        .map(|letter| PathBuf::from(format!("{}:\\", letter as char)))
        .filter(|path| fixed_drive(path))
        .find_map(|root| picker_directory(&root, google_volume(&root), false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_letter_and_local_folder_settings() {
        for setting in ["K", "K:", "K:\\"] {
            assert_eq!(local_path(setting).unwrap(), Path::new("K:\\"));
        }
        let folder = r"D:\Cloud\Drive";
        assert_eq!(local_path(folder).unwrap(), Path::new(folder));
        for setting in ["", "relative", r"\\server\share", "D:relative"] {
            assert!(local_path(setting).is_none());
        }
    }

    #[test]
    fn prefer_personal_books_and_ignore_unrelated_or_missing_volumes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        assert_eq!(picker_directory(&root.join("gone"), true, false), None);
        assert_eq!(picker_directory(root, true, false).as_deref(), Some(root));
        let personal = root.join("My Drive");
        std::fs::create_dir(&personal).unwrap();
        assert_eq!(picker_directory(root, false, false), None);
        assert_eq!(
            picker_directory(root, false, true).as_ref(),
            Some(&personal)
        );
        assert_eq!(
            picker_directory(root, true, false).as_ref(),
            Some(&personal)
        );
        std::fs::create_dir(root.join(".shortcut-targets-by-id")).unwrap();
        assert_eq!(picker_directory(root, false, false), Some(personal));
    }
}
