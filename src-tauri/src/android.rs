use crate::model::{ErrorCode, LibraryError, LibraryResult};
use serde_json::json;
use std::{collections::HashMap, fs::File, sync::Mutex};
use tauri::{
    AppHandle, Manager, Wry,
    plugin::{Builder, PluginHandle, TauriPlugin},
};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

pub struct Android(pub PluginHandle<Wry>);
pub struct Document {
    pub name: String,
    pub file: FilePath,
}
type Documents = Mutex<HashMap<String, Document>>;

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("folio-android")
        .setup(|app, api| {
            app.manage(Android(
                api.register_android_plugin("io.folio.reader", "FolioPlugin")?,
            ));
            app.manage(Documents::default());
            Ok(())
        })
        .build()
}

fn unavailable(error: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::FileUnavailable, error.to_string())
}

#[tauri::command]
pub async fn pick_drive_epubs(app: AppHandle, open_app: bool) -> LibraryResult<Vec<String>> {
    crate::background(move || {
        let uris = app
            .state::<Android>()
            .0
            .run_mobile_plugin::<Vec<String>>("pickDriveEpubs", json!({"openApp": open_app}))
            .map_err(unavailable)?;
        let files = uris
            .into_iter()
            .map(|uri| {
                let url = tauri::Url::parse(&uri).map_err(unavailable)?;
                if url.scheme() != "content" {
                    return Err(unavailable("Expected a Drive document"));
                }
                Ok(FilePath::Url(url))
            })
            .collect::<LibraryResult<Vec<_>>>()?;
        remember(&app, files)
    })
    .await
}

// Only the picker can grant a document. The webview receives single-use IDs,
// never filesystem paths or arbitrary content provider access.
pub fn remember(app: &AppHandle, files: Vec<FilePath>) -> LibraryResult<Vec<String>> {
    let mut tokens = Vec::new();
    for file in files {
        let name = app
            .state::<Android>()
            .0
            .run_mobile_plugin::<String>("displayName", json!({"uri": file.to_string()}))
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Book {}.epub", tokens.len() + 1));
        let token = uuid::Uuid::new_v4().to_string();
        app.state::<Documents>()
            .lock()
            .map_err(unavailable)?
            .insert(token.clone(), Document { name, file });
        tokens.push(token);
    }
    Ok(tokens)
}

pub fn take(app: &AppHandle, token: &str) -> LibraryResult<Document> {
    app.state::<Documents>()
        .lock()
        .map_err(unavailable)?
        .remove(token)
        .ok_or_else(|| unavailable("Document selection expired"))
}

pub fn open(app: &AppHandle, file: FilePath) -> LibraryResult<File> {
    if !matches!(&file, FilePath::Url(url) if url.scheme() == "content") {
        return Err(unavailable("Expected an Android content URI"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    app.fs().open(file, options).map_err(unavailable)
}
