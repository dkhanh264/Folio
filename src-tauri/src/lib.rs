#[cfg(target_os = "android")]
mod android;
mod annotations;
#[cfg(desktop)]
mod drive;
mod epub;
mod library;
mod model;
mod reader;
mod speech;

#[cfg(test)]
mod tests;

use library::Library;
use model::*;
#[cfg(not(target_os = "android"))]
use std::path::PathBuf;
use std::{
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{
    AppHandle, Manager, State, WebviewWindow,
    ipc::{Channel, Response},
};
use tauri_plugin_dialog::{DialogExt, FileAccessMode};

struct LibraryState(Result<Arc<Library>, String>);

#[derive(Default)]
struct OpenFiles(Mutex<Vec<String>>);

async fn background<T: Send + 'static>(
    task: impl FnOnce() -> LibraryResult<T> + Send + 'static,
) -> LibraryResult<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| LibraryError::new(ErrorCode::Storage, error.to_string()))?
}

async fn with_library<T: Send + 'static>(
    state: &LibraryState,
    task: impl FnOnce(&Library) -> LibraryResult<T> + Send + 'static,
) -> LibraryResult<T> {
    let library = state
        .0
        .as_ref()
        .map_err(|detail| LibraryError::new(ErrorCode::Storage, detail.clone()))?
        .clone();
    background(move || task(&library)).await
}

#[cfg(not(target_os = "android"))]
fn picked_path(path: tauri_plugin_dialog::FilePath) -> LibraryResult<PathBuf> {
    path.into_path()
        .map_err(|error| LibraryError::new(ErrorCode::Picker, error.to_string()))
}

#[tauri::command]
async fn list_library(
    state: State<'_, LibraryState>,
    filter: LibraryFilter,
) -> LibraryResult<LibrarySnapshot> {
    with_library(&state, move |library| library.snapshot(filter)).await
}

#[tauri::command]
async fn pick_epubs(window: WebviewWindow, title: String) -> LibraryResult<Vec<String>> {
    background(move || pick_epub_files(&window, title, None)).await
}

fn pick_epub_files(
    window: &WebviewWindow,
    title: String,
    directory: Option<&Path>,
) -> LibraryResult<Vec<String>> {
    #[cfg(target_os = "android")]
    let extensions = [
        "application/epub+zip",
        "application/octet-stream",
        "application/zip",
    ];
    #[cfg(not(target_os = "android"))]
    let extensions = ["epub"];
    let picker = window
        .dialog()
        .file()
        .set_title(title)
        .add_filter("EPUB", &extensions)
        .set_file_access_mode(FileAccessMode::Copy);
    let picker = match directory {
        Some(path) => picker.set_directory(path),
        None => picker,
    };
    #[cfg(desktop)]
    let picker = picker.set_parent(window);
    let files = picker.blocking_pick_files().unwrap_or_default();
    #[cfg(target_os = "android")]
    return android::remember(window.app_handle(), files);
    #[cfg(not(target_os = "android"))]
    files
        .into_iter()
        .map(|file| Ok(picked_path(file)?.to_string_lossy().into_owned()))
        .collect()
}

#[tauri::command]
fn take_open_files(files: State<'_, OpenFiles>) -> LibraryResult<Vec<String>> {
    let mut pending = files
        .0
        .lock()
        .map_err(|error| LibraryError::new(ErrorCode::Storage, error.to_string()))?;
    Ok(std::mem::take(&mut *pending))
}

#[tauri::command]
async fn import_books(
    app: AppHandle,
    state: State<'_, LibraryState>,
    paths: Vec<String>,
    on_progress: Channel<ImportProgress>,
) -> LibraryResult<ImportSummary> {
    #[cfg(not(target_os = "android"))]
    let _ = app;
    with_library(&state, move |library| {
        let total = paths.len() as u32;
        let mut result = ImportSummary::default();
        for (index, path) in paths.iter().enumerate() {
            #[cfg(target_os = "android")]
            let document = android::take(&app, path)?;
            #[cfg(target_os = "android")]
            let path = &document.name;
            let path = Path::new(path);
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let report = |bytes_read, bytes_total| {
                let _ = on_progress.send(ImportProgress {
                    name: name.clone(),
                    index: index as u32 + 1,
                    total,
                    bytes_read,
                    bytes_total,
                });
            };
            report(0, 0);
            #[cfg(target_os = "android")]
            let imported = android::open(&app, document.file).and_then(|file| {
                let size = file
                    .metadata()
                    .ok()
                    .filter(|info| info.is_file() && info.len() > 0)
                    .map(|info| info.len());
                library.import_stream(path, file, size, report)
            });
            #[cfg(not(target_os = "android"))]
            let imported = library.import(path, report);
            match imported {
                Ok(()) => result.imported += 1,
                Err(error) => result.failures.push(ImportFailure { name, error }),
            }
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
async fn book_cover(state: State<'_, LibraryState>, id: String) -> LibraryResult<Option<String>> {
    with_library(&state, move |library| library.cover(&id)).await
}

#[tauri::command]
async fn edit_book(state: State<'_, LibraryState>, book: BookUpdate) -> LibraryResult<()> {
    with_library(&state, move |library| library.update(book)).await
}

#[tauri::command]
async fn choose_cover(
    window: WebviewWindow,
    state: State<'_, LibraryState>,
    id: String,
    title: String,
) -> LibraryResult<bool> {
    with_library(&state, move |library| {
        let picker = window
            .dialog()
            .file()
            .set_title(title)
            .add_filter("Image", &["jpg", "jpeg", "png", "gif", "webp", "svg"])
            .set_file_access_mode(FileAccessMode::Copy);
        #[cfg(desktop)]
        let picker = picker.set_parent(&window);
        let Some(file) = picker.blocking_pick_file() else {
            return Ok(false);
        };
        #[cfg(target_os = "android")]
        library.replace_cover_stream(&id, android::open(window.app_handle(), file)?)?;
        #[cfg(not(target_os = "android"))]
        library.replace_cover(&id, &picked_path(file)?)?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn delete_book(state: State<'_, LibraryState>, id: String) -> LibraryResult<()> {
    with_library(&state, move |library| library.delete(&id)).await
}

#[tauri::command]
async fn save_collection(
    state: State<'_, LibraryState>,
    id: Option<String>,
    name: String,
) -> LibraryResult<String> {
    with_library(&state, move |library| {
        library.save_collection(id.as_deref(), &name)
    })
    .await
}

#[tauri::command]
async fn delete_collection(state: State<'_, LibraryState>, id: String) -> LibraryResult<()> {
    with_library(&state, move |library| library.delete_collection(&id)).await
}

#[tauri::command]
async fn open_book(state: State<'_, LibraryState>, id: String) -> LibraryResult<ReaderBook> {
    with_library(&state, move |library| library.open_book(&id)).await
}

#[tauri::command]
async fn epub_entry(
    state: State<'_, LibraryState>,
    id: String,
    name: String,
) -> LibraryResult<Response> {
    with_library(&state, move |library| {
        library.read_entry(&id, &name).map(Response::new)
    })
    .await
}

#[tauri::command]
async fn save_reading_position(
    state: State<'_, LibraryState>,
    id: String,
    position: ReadingPosition,
) -> LibraryResult<()> {
    with_library(&state, move |library| library.save_position(&id, position)).await
}

#[tauri::command]
async fn reader_settings(state: State<'_, LibraryState>) -> LibraryResult<ReaderSettings> {
    with_library(&state, Library::reader_settings).await
}

#[tauri::command]
async fn save_reader_settings(
    state: State<'_, LibraryState>,
    settings: ReaderSettings,
) -> LibraryResult<()> {
    with_library(&state, move |library| {
        library.save_reader_settings(settings)
    })
    .await
}

#[tauri::command]
async fn list_annotations(
    state: State<'_, LibraryState>,
    id: String,
) -> LibraryResult<Vec<Annotation>> {
    with_library(&state, move |library| library.list_annotations(&id)).await
}

#[tauri::command]
async fn save_annotation(
    state: State<'_, LibraryState>,
    id: String,
    draft: AnnotationDraft,
) -> LibraryResult<Annotation> {
    with_library(&state, move |library| library.save_annotation(&id, draft)).await
}

#[tauri::command]
async fn delete_annotation(
    state: State<'_, LibraryState>,
    id: String,
    annotation_id: String,
) -> LibraryResult<()> {
    with_library(&state, move |library| {
        library.delete_annotation(&id, &annotation_id)
    })
    .await
}

#[cfg(not(target_os = "android"))]
fn receive_files(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    use tauri::Emitter;
    let paths: Vec<_> = paths
        .into_iter()
        .filter(|path| {
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("epub"))
        })
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    if paths.is_empty() {
        return;
    }
    if let Ok(mut pending) = app.state::<OpenFiles>().0.lock() {
        pending.extend(paths);
    }
    let _ = app.emit_to("main", "folio-open-files", ());
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(OpenFiles::default());
    #[cfg(desktop)]
    let builder = builder.manage(drive::Downloads::default());
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(tauri_plugin_fs::init())
        .plugin(android::init());
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        receive_files(
            app,
            args.iter().skip(1).map(|arg| Path::new(&cwd).join(arg)),
        );
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = app.path().app_data_dir();
            #[cfg(not(target_os = "android"))]
            app.manage(speech::SpeechEngine::new(
                app.path().resource_dir().ok(),
                data.as_ref().ok().cloned(),
            ));
            let library = data.map_err(|error| error.to_string()).and_then(|path| {
                Library::open(path)
                    .map(Arc::new)
                    .map_err(|error| error.to_string())
            });
            app.manage(LibraryState(library));
            #[cfg(any(windows, target_os = "linux"))]
            if let Ok(directory) = std::env::current_dir() {
                receive_files(
                    app.handle(),
                    std::env::args_os().skip(1).map(|arg| directory.join(arg)),
                );
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_library,
            pick_epubs,
            #[cfg(desktop)]
            drive::start_drive,
            #[cfg(desktop)]
            drive::poll_drive,
            #[cfg(desktop)]
            drive::finish_drive,
            #[cfg(target_os = "android")]
            android::pick_drive_epubs,
            take_open_files,
            import_books,
            book_cover,
            edit_book,
            choose_cover,
            delete_book,
            save_collection,
            delete_collection,
            open_book,
            epub_entry,
            save_reading_position,
            reader_settings,
            save_reader_settings,
            list_annotations,
            save_annotation,
            delete_annotation,
            speech::speech_voices,
            speech::speech_download_voice,
            speech::speech_import_voice,
            speech::speech_prepare,
            speech::speech_start,
            speech::speech_enqueue,
            speech::speech_control,
        ])
        .build(tauri::generate_context!())
        .expect("Folio failed to start");

    app.run(|_app, _event| {
        #[cfg(any(target_os = "ios", target_os = "macos"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            receive_files(
                _app,
                urls.into_iter().filter_map(|url| url.to_file_path().ok()),
            );
        }
    });
}
