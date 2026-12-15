use crate::{
    epub,
    library::{Library, normalize},
    model::*,
};
use std::{
    fs,
    io::{Cursor, Write},
    sync::Arc,
};
use tempfile::tempdir;
use zip::{ZipWriter, write::SimpleFileOptions};

#[test]
fn imports_provider_streams_without_paths_or_lengths() {
    let dir = tempdir().unwrap();
    let library = Library::open(dir.path().into()).unwrap();
    let bytes = book_archive("Từ điện thoại", false, false);
    let name = std::path::Path::new("document:123");
    let mut reports = Vec::new();
    let import = |expected| library.import_stream(name, bytes.as_slice(), expected, |_, _| {});
    let size = bytes.len() as u64;
    assert_eq!(
        import(Some(size + 1)).unwrap_err().code,
        ErrorCode::FileUnavailable
    );
    library
        .import_stream(name, bytes.as_slice(), None, |n, total| {
            reports.push((n, total))
        })
        .unwrap();
    assert_eq!(reports.last(), Some(&(size, size)));
    assert_eq!(import(None).unwrap_err().code, ErrorCode::Duplicate);
    let book = library
        .snapshot(Default::default())
        .unwrap()
        .books
        .remove(0);
    assert_eq!(book.title, "Từ điện thoại");
    assert!(library.open_book(&book.id).is_ok());
    assert_eq!(
        library
            .replace_cover_stream(&book.id, &b"bad"[..])
            .unwrap_err()
            .code,
        ErrorCode::InvalidCover
    );
}

#[test]
fn upgrades_m1_library_and_restores_cfi_and_preferences() {
    let temp = tempdir().unwrap();
    let root = temp.path().to_path_buf();
    let old = rusqlite::Connection::open(root.join("library.sqlite3")).unwrap();
    old.execute_batch(include_str!("../migrations/001_library.sql"))
        .unwrap();
    old.pragma_update(None, "user_version", 1).unwrap();
    old.execute_batch(
        "INSERT INTO items (id,title,title_norm,author,author_norm,language,sha256,added_at)
        VALUES ('old','Đường vào sách','duong vao sach','','','vi','old-hash',1);
        INSERT INTO ebook_files VALUES ('old','existing.epub','epub',1);
        INSERT INTO collections VALUES ('collection','Sách Việt','sach viet');
        INSERT INTO collection_items VALUES ('collection','old');",
    )
    .unwrap();
    fs::create_dir(root.join("books")).unwrap();
    fs::write(
        root.join("books/existing.epub"),
        book_archive("Đường vào sách", false, false),
    )
    .unwrap();
    drop(old);

    let library = Library::open(root.clone()).unwrap();
    let book = library.open_book("old").unwrap();
    assert!(book.cfi.is_none());
    assert_eq!(book.language, "vi");
    assert!(
        book.entries
            .iter()
            .any(|entry| entry.name == "OPS/chapter.xhtml")
    );
    assert!(
        String::from_utf8(library.read_entry("old", "OPS/chapter.xhtml").unwrap())
            .unwrap()
            .contains("Folio")
    );
    assert!(library.read_entry("old", "../library.sqlite3").is_err());
    let cfi = "epubcfi(/6/2[chapter]!/4/2/1:7)";
    library
        .save_position(
            "old",
            ReadingPosition {
                cfi: cfi.to_owned(),
                fraction: 0.37,
                finished: false,
            },
        )
        .unwrap();
    let settings = ReaderSettings {
        theme: ReaderTheme::Sepia,
        font: ReaderFont::BeVietnamPro,
        ..Default::default()
    };
    library.save_reader_settings(settings).unwrap();
    drop(library);

    let library = Library::open(root).unwrap();
    assert_eq!(library.open_book("old").unwrap().cfi.as_deref(), Some(cfi));
    assert_eq!(library.reader_settings().unwrap(), settings);
    let snapshot = library.snapshot(Default::default()).unwrap();
    assert_eq!(snapshot.books[0].status, BookStatus::Reading);
    assert_eq!(snapshot.books[0].progress_pct, 37.0);
    assert_eq!(snapshot.books[0].collection_ids, ["collection"]);
}

#[test]
fn migrates_m2_and_keeps_each_annotation_at_its_cfi_after_reopen() {
    let temp = tempdir().unwrap();
    let root = temp.path().to_path_buf();
    let old = rusqlite::Connection::open(root.join("library.sqlite3")).unwrap();
    old.execute_batch(include_str!("../migrations/001_library.sql"))
        .unwrap();
    old.execute_batch(include_str!("../migrations/002_reader.sql"))
        .unwrap();
    old.pragma_update(None, "user_version", 2).unwrap();
    let point = "epubcfi(/6/2[chapter]!/4/2/1:7)";
    let range = "epubcfi(/6/2[chapter]!/4/2,/1:7,/1:24)";
    old.execute_batch(
        "INSERT INTO items (id,title,title_norm,author,author_norm,language,sha256,added_at)
         VALUES ('a','A','a','','','vi','first-hash',1),
                ('b','B','b','','','vi','second-hash',2);",
    )
    .unwrap();
    old.execute("INSERT INTO progress VALUES ('a',?1,1)", [point])
        .unwrap();
    drop(old);

    let library = Library::open(root.clone()).unwrap();
    let draft = |kind, cfi: &str, note: Option<&str>, color| AnnotationDraft {
        kind,
        cfi: cfi.to_string(),
        text: "Gió đầu mùa".into(),
        note: note.map(str::to_string),
        color,
    };
    let highlight = library
        .save_annotation(
            "a",
            draft(
                AnnotationKind::Highlight,
                range,
                None,
                Some(HighlightStyle::Purple),
            ),
        )
        .unwrap();
    let updated = library
        .save_annotation(
            "a",
            draft(
                AnnotationKind::Highlight,
                range,
                None,
                Some(HighlightStyle::Underline),
            ),
        )
        .unwrap();
    assert_eq!(updated.id, highlight.id);
    assert_eq!(updated.created_at, highlight.created_at);
    let note = library
        .save_annotation(
            "a",
            draft(AnnotationKind::Note, range, Some("Đọc lại"), None),
        )
        .unwrap();
    let edited = library
        .save_annotation(
            "a",
            draft(
                AnnotationKind::Note,
                range,
                Some("  Đọc lại đoạn này  "),
                None,
            ),
        )
        .unwrap();
    assert_eq!(edited.id, note.id);
    let bookmark = library
        .save_annotation("a", draft(AnnotationKind::Bookmark, point, None, None))
        .unwrap();
    let other_book = library
        .save_annotation("b", draft(AnnotationKind::Bookmark, point, None, None))
        .unwrap();
    assert_eq!(
        library.delete_annotation("b", &note.id).unwrap_err().code,
        ErrorCode::NotFound
    );
    assert_eq!(
        library
            .save_annotation("a", draft(AnnotationKind::Note, range, Some("  "), None))
            .unwrap_err()
            .code,
        ErrorCode::InvalidAnnotation
    );
    assert_eq!(
        library
            .save_annotation("absent", draft(AnnotationKind::Bookmark, point, None, None))
            .unwrap_err()
            .code,
        ErrorCode::NotFound
    );
    drop(library);

    let library = Library::open(root).unwrap();
    let items = library.list_annotations("a").unwrap();
    assert_eq!(items.len(), 3);
    let saved = |id: &str| &items.iter().find(|item| item.id == id).unwrap().annotation;
    assert_eq!(saved(&highlight.id).cfi, range);
    assert_eq!(saved(&highlight.id).color, Some(HighlightStyle::Underline));
    assert_eq!(saved(&note.id).cfi, range);
    assert_eq!(saved(&note.id).note.as_deref(), Some("Đọc lại đoạn này"));
    assert_eq!(saved(&bookmark.id).cfi, point);
    let position: String = library
        .connection()
        .unwrap()
        .query_row("SELECT cfi FROM progress WHERE item_id = 'a'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(position, point);
    library.delete_annotation("a", &note.id).unwrap();
    assert_eq!(library.list_annotations("a").unwrap().len(), 2);
    library.delete("a").unwrap();
    assert!(library.list_annotations("a").unwrap().is_empty());
    assert_eq!(library.list_annotations("b").unwrap()[0].id, other_book.id);
}

fn book_archive(title: &str, protected: bool, legacy: bool) -> Vec<u8> {
    let directory = r#"<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
    let legacy_tag = if legacy {
        r#"<meta name="cover" content="cover"/>"#
    } else {
        ""
    };
    let properties = if legacy {
        ""
    } else {
        "properties=\"cover-image\""
    };
    let opf = format!(
        r#"<package xmlns="http://www.idpf.org/2007/opf" version="{}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>Đặng Thùy Trâm</dc:creator><dc:language>vi</dc:language>{legacy_tag}</metadata><manifest><item id="chapter" media-type="application/xhtml+xml" href="chapter.xhtml"/><item id="cover" {properties} media-type="image/gif" href="Art%20Work.gif"/></manifest><spine><itemref idref="chapter"/></spine></package>"#,
        if legacy { "2.0" } else { "3.0" }
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut files: Vec<(&str, &[u8])> = vec![
        ("mimetype", b"application/epub+zip"), ("META-INF/container.xml", directory.as_bytes()), ("OPS/book.opf", opf.as_bytes()),
        ("OPS/chapter.xhtml", b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>Folio</title></head><body><p>Folio</p></body></html>"),
        ("OPS/Art Work.gif", b"GIF89a"),
    ];
    if protected {
        files.push(("META-INF/encryption.xml", br#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/></EncryptedData></encryption>"#));
    }
    for (path, data) in files {
        zip.start_file(path, options).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn reads_epub2_and_epub3_metadata_and_packaged_cover() {
    for legacy in [true, false] {
        let book = epub::read(Cursor::new(book_archive("Đường vào sách", false, legacy))).unwrap();
        assert_eq!(book.title.as_deref(), Some("Đường vào sách"));
        assert_eq!(book.author, "Đặng Thùy Trâm");
        assert_eq!(book.language, "vi");
        assert_eq!(book.cover.unwrap().mime, "image/gif");
    }
}

#[test]
fn rejects_broken_and_encrypted_epub() {
    let invalid = epub::read(Cursor::new(b"invalid archive")).err().unwrap();
    assert_eq!(invalid.code, ErrorCode::InvalidEpub);
    let protected = epub::read(Cursor::new(book_archive("Protected book", true, false)))
        .err()
        .unwrap();
    assert_eq!(protected.code, ErrorCode::ProtectedEpub);
}

#[test]
fn vietnamese_search_normalizes_case_combining_marks_and_crossed_d() {
    assert_eq!(normalize("  Đặng THU\u{300}Y   Trâm "), "dang thuy tram");
    assert_eq!(normalize("đường ĐI"), "duong di");
}

#[test]
fn library_persists_imports_changes_and_deletes_files() {
    let temp = tempdir().unwrap();
    let root = temp.path().join("data");
    let source = temp.path().join("source.epub");
    let replacement = temp.path().join("replacement.gif");
    fs::write(&source, book_archive("Đường vào sách", false, false)).unwrap();
    fs::write(&replacement, b"GIF87a").unwrap();
    let database = Library::open(root.clone()).unwrap();
    let mut progress = Vec::new();
    database
        .import(&source, |read, size| progress.push((read, size)))
        .unwrap();
    assert_eq!(progress.first().unwrap().0, 0);
    let (read, size) = progress.last().unwrap();
    assert_eq!(read, size);
    assert_eq!(
        database.import(&source, |_, _| {}).unwrap_err().code,
        ErrorCode::Duplicate
    );
    let collection = database.save_collection(None, "Đọc hè").unwrap();
    assert_eq!(
        database.save_collection(None, " DOC HE ").unwrap_err().code,
        ErrorCode::DuplicateCollection
    );
    let all = database
        .snapshot(LibraryFilter {
            query: "dang thuy tram".to_owned(),
            ..Default::default()
        })
        .unwrap();
    let book = &all.books[0];
    let id = book.id.clone();
    let original_cover = book.cover_key.clone().unwrap();
    assert!(
        database
            .cover(&id)
            .unwrap()
            .unwrap()
            .starts_with("data:image/gif;base64,")
    );
    database
        .update(BookUpdate {
            id: id.clone(),
            title: "Sách đã sửa".to_owned(),
            author: book.author.clone(),
            language: "vi-VN".to_owned(),
            status: BookStatus::Reading,
            collection_ids: vec![collection.clone()],
        })
        .unwrap();
    database.replace_cover(&id, &replacement).unwrap();
    assert!(!root.join("covers").join(original_cover).exists());
    database
        .save_collection(Some(&collection), "Mùa hè")
        .unwrap();
    drop(database);

    let database = Library::open(root.clone()).unwrap();
    let results = database
        .snapshot(LibraryFilter {
            query: "sach da sua".to_owned(),
            status: Some(BookStatus::Reading),
            collection_id: Some(collection.clone()),
            sort: BookSort::Title,
        })
        .unwrap();
    assert_eq!(results.total, 1);
    assert_eq!(results.books[0].language, "vi-VN");
    assert_eq!(results.collections[0].book_count, 1);
    assert_eq!(results.collections[0].name, "Mùa hè");
    database.delete_collection(&collection).unwrap();
    assert_eq!(database.snapshot(Default::default()).unwrap().total, 1);
    database.delete(&id).unwrap();
    assert_eq!(database.snapshot(Default::default()).unwrap().total, 0);
    for folder in ["books", "covers"] {
        assert_eq!(fs::read_dir(root.join(folder)).unwrap().count(), 0);
    }
    assert!(source.exists());
}

#[test]
fn concurrent_imports_keep_one_book_and_one_copy() {
    let temp = tempdir().unwrap();
    let root = temp.path().join("data");
    let source = temp.path().join("reading.epub");
    fs::write(&source, book_archive("Một cuốn sách", false, false)).unwrap();
    let library = Arc::new(Library::open(root.clone()).unwrap());
    let results = std::thread::scope(|scope| {
        let first = scope.spawn(|| library.import(&source, |_, _| {}));
        let second = scope.spawn(|| library.import(&source, |_, _| {}));
        [first.join().unwrap(), second.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results.into_iter().find_map(Result::err).unwrap().code,
        ErrorCode::Duplicate
    );
    assert_eq!(library.snapshot(Default::default()).unwrap().total, 1);
    assert_eq!(fs::read_dir(root.join("books")).unwrap().count(), 1);
}

#[test]
#[ignore = "requires EPUBs downloaded using scripts/fetch-fixtures.mjs"]
fn import_twenty_public_epubs_and_reopen() {
    let fixture_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures");
    let files = fs::read_dir(fixture_dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "epub")
        })
        .take(20)
        .collect::<Vec<_>>();
    assert_eq!(files.len(), 20);
    let temp = tempdir().unwrap();
    let library = Library::open(temp.path().to_path_buf()).unwrap();
    for source in &files {
        library
            .import(source, |_, _| {})
            .unwrap_or_else(|error| panic!("{}: {error}", source.display()));
    }
    assert_eq!(
        library.import(&files[0], |_, _| {}).unwrap_err().code,
        ErrorCode::Duplicate
    );
    drop(library);
    let library = Library::open(temp.path().to_path_buf()).unwrap();
    let snapshot = library.snapshot(Default::default()).unwrap();
    assert_eq!(snapshot.total, 20);
    assert!(snapshot.books.iter().all(|book| !book.title.is_empty()));
    assert!(snapshot.books.iter().any(|book| book.cover_key.is_some()));
}
