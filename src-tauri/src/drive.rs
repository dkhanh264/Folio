#[cfg(windows)]
mod mount;

use crate::model::{ErrorCode, LibraryError, LibraryResult};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Default)]
pub struct Downloads(Mutex<Option<Session>>);

#[derive(PartialEq, Eq, Clone, Copy)]
struct Stamp {
    size: u64,
    modified: SystemTime,
}

struct Candidate {
    id: String,
    stamp: Stamp,
    seen: Instant,
    ready: bool,
}

struct Session {
    id: String,
    directory: PathBuf,
    before: HashMap<PathBuf, Stamp>,
    candidates: HashMap<PathBuf, Candidate>,
}

#[derive(serde::Serialize)]
pub struct Download {
    id: String,
    name: String,
    size: u64,
}

fn error(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::Picker, detail.to_string())
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    Some(Stamp {
        size: meta.len(),
        modified: meta.modified().ok()?,
    })
}

// Browser downloads have no reliable origin marker. Only show the user
// metadata for changed EPUBs in this directory until they confirm a choice.
fn snapshot(directory: &Path) -> LibraryResult<HashMap<PathBuf, Stamp>> {
    Ok(fs::read_dir(directory)
        .map_err(error)?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.extension()?.eq_ignore_ascii_case("epub")
                || entry.file_name().to_string_lossy().starts_with('.')
            {
                return None;
            }
            stamp(&path).map(|info| (path, info))
        })
        .collect())
}

impl Session {
    fn new(directory: PathBuf) -> LibraryResult<Self> {
        Ok(Self {
            id: Uuid::new_v4().to_string(),
            before: snapshot(&directory)?,
            directory,
            candidates: HashMap::new(),
        })
    }

    fn poll(&mut self, now: Instant) -> LibraryResult<(Vec<Download>, bool)> {
        let mut current = snapshot(&self.directory)?;
        current.retain(|path, info| self.before.get(path) != Some(info));
        self.candidates
            .retain(|path, item| current.get(path) == Some(&item.stamp));
        let mut downloads = vec![];
        let mut notify = false;
        for (path, info) in current {
            let item = self
                .candidates
                .entry(path.clone())
                .or_insert_with(|| Candidate {
                    id: Uuid::new_v4().to_string(),
                    stamp: info,
                    seen: now,
                    ready: false,
                });
            if now.saturating_duration_since(item.seen) >= Duration::from_secs(1) {
                notify |= !item.ready;
                item.ready = true;
                downloads.push(Download {
                    id: item.id.clone(),
                    name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    size: info.size,
                });
            }
        }
        downloads.sort_by(|a, b| a.name.cmp(&b.name));
        Ok((downloads, notify))
    }

    fn selected(&self, ids: &[String]) -> LibraryResult<Vec<String>> {
        ids.iter()
            .map(|id| {
                let (path, item) = self
                    .candidates
                    .iter()
                    .find(|(_, item)| item.ready && item.id == *id)
                    .ok_or_else(|| error("Selection expired"))?;
                if stamp(path) != Some(item.stamp) {
                    return Err(error("Download changed"));
                }
                path.to_str()
                    .map(str::to_owned)
                    .ok_or_else(|| error("Invalid file name"))
            })
            .collect()
    }
}

#[cfg(windows)]
fn open_drive() -> LibraryResult<()> {
    use windows::{
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        core::w,
    };
    // Only open this fixed HTTPS URL in the default browser.
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            w!("https://drive.google.com/drive/my-drive"),
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err(error("Could not open Google Drive"));
    }
    Ok(())
}

#[cfg(not(windows))]
fn open_drive() -> LibraryResult<()> {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(opener)
        .arg("https://drive.google.com/drive/my-drive")
        .spawn()
        .map_err(error)?;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum DriveStart {
    #[cfg(windows)]
    Local {
        files: Vec<String>,
    },
    Web {
        session: String,
    },
}

#[tauri::command]
pub async fn start_drive(window: WebviewWindow) -> LibraryResult<DriveStart> {
    crate::background(move || {
        #[cfg(windows)]
        if let Some(directory) = mount::find() {
            // A cancelled native dialog is an empty selection, never a request
            // to launch the browser or start watching Downloads.
            let files = crate::pick_epub_files(&window, "Google Drive".into(), Some(&directory))?;
            return Ok(DriveStart::Local { files });
        }
        let session = Session::new(window.path().download_dir().map_err(error)?)?;
        let id = session.id.clone();
        open_drive()?;
        *window.state::<Downloads>().0.lock().map_err(error)? = Some(session);
        Ok(DriveStart::Web { session: id })
    })
    .await
}

#[tauri::command]
pub async fn poll_drive(window: WebviewWindow, session: String) -> LibraryResult<Vec<Download>> {
    crate::background(move || {
        let (downloads, notify) = window
            .state::<Downloads>()
            .0
            .lock()
            .map_err(error)?
            .as_mut()
            .filter(|s| s.id == session)
            .ok_or_else(|| error("Session expired"))?
            .poll(Instant::now())?;
        if notify && !window.is_focused().unwrap_or(true) {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
        Ok(downloads)
    })
    .await
}

#[tauri::command]
pub async fn finish_drive(
    window: WebviewWindow,
    session: String,
    ids: Vec<String>,
) -> LibraryResult<Vec<String>> {
    crate::background(move || {
        let state = window.state::<Downloads>();
        let mut active = state.0.lock().map_err(error)?;
        let files = active
            .as_ref()
            .filter(|s| s.id == session)
            .ok_or_else(|| error("Session expired"))?
            .selected(&ids)?;
        *active = None;
        Ok(files)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_stable_new_epubs_are_offered_and_selection_is_explicit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        fs::write(dir.join("old.epub"), b"old").unwrap();
        let mut session = Session::new(dir.to_owned()).unwrap();
        for file in [
            "partial.epub.crdownload",
            ".pending.epub",
            "book.EPUB",
            "other.epub",
            "archive.zip",
        ] {
            fs::write(dir.join(file), b"test").unwrap();
        }
        fs::create_dir(dir.join("folder.epub")).unwrap();
        let start = Instant::now();
        assert!(session.poll(start).unwrap().0.is_empty());
        let (items, notify) = session.poll(start + Duration::from_secs(2)).unwrap();
        assert!(notify);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].name, "book.EPUB");
        assert!(!session.poll(start + Duration::from_secs(3)).unwrap().1);
        assert!(session.selected(&[]).unwrap().is_empty());
        let choice = [items[0].id.clone()];
        assert_eq!(
            session.selected(&choice).unwrap(),
            vec![dir.join("book.EPUB").to_str().unwrap()]
        );
        fs::write(dir.join("book.EPUB"), b"updated").unwrap();
        assert!(session.selected(&choice).is_err());
        assert_eq!(
            session
                .poll(start + Duration::from_secs(4))
                .unwrap()
                .0
                .len(),
            1
        );
        fs::remove_file(dir.join("other.epub")).unwrap();
        assert!(session.selected(&[items[1].id.clone()]).is_err());
        assert!(session.selected(&["unknown".into()]).is_err());
    }
}
