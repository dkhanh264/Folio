fn main() {
    let target = std::env::var("CARGO_CFG_TARGET_OS").expect("Cargo target OS");
    let native_ios = target == "ios" && std::env::var_os("CARGO_FEATURE_NATIVE_ZEROTTS").is_some();
    println!("cargo:rustc-check-cfg=cfg(folio_narration)");
    if matches!(target.as_str(), "windows" | "linux") || native_ios {
        println!("cargo:rustc-cfg=folio_narration");
    }
    #[cfg(target_os = "macos")]
    if native_ios {
        println!("cargo:rerun-if-changed=src/speech/ios_audio.m");
        cc::Build::new()
            .file("src/speech/ios_audio.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("folio_ios_audio");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
    }
    let manifest = tauri_build::AppManifest::new().commands(&[
        "list_library",
        "pick_epubs",
        "start_drive",
        "poll_drive",
        "finish_drive",
        "pick_drive_epubs",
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
        "speech_download_voice",
        "speech_import_voice",
        "speech_prepare",
        "speech_start",
        "speech_enqueue",
        "speech_control",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Folio Tauri configuration is invalid");
}
