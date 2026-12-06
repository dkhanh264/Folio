fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "list_library",
        "pick_epubs",
        "take_open_files",
        "import_books",
        "book_cover",
        "edit_book",
        "choose_cover",
        "delete_book",
        "save_collection",
        "delete_collection",
        "open_book",
        "epub_entry",
        "save_reading_position",
        "reader_settings",
        "save_reader_settings",
        "list_annotations",
        "save_annotation",
        "delete_annotation",
        "speech_voices",
        "speech_download_vivos",
        "speech_start",
        "speech_enqueue",
        "speech_control",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Folio Tauri configuration is invalid");
}
