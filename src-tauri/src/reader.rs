use crate::{library::Library, model::*};
use rusqlite::{OptionalExtension, params};
use std::{
    fs::File,
    io::Read,
    time::{SystemTime, UNIX_EPOCH},
};
use zip::ZipArchive;

const MAX_ENTRY_SIZE: u64 = 64 * 1024 * 1024;

fn invalid_epub(error: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::InvalidEpub, error.to_string())
}

fn not_found() -> LibraryError {
    LibraryError::new(ErrorCode::NotFound, "Book is no longer in the library")
}

impl Library {
    fn archive(&self, name: &str) -> LibraryResult<ZipArchive<File>> {
        let path = self.managed_path("books", name).ok_or_else(not_found)?;
        let file = File::open(path)
            .map_err(|error| LibraryError::new(ErrorCode::FileUnavailable, error.to_string()))?;
        ZipArchive::new(file).map_err(invalid_epub)
    }

    pub fn open_book(&self, id: &str) -> LibraryResult<ReaderBook> {
        let (title, language, cfi, path): (String, String, Option<String>, String) = self.connection()?.query_row(
            "SELECT i.title, i.language, p.cfi, e.path FROM items i JOIN ebook_files e ON e.item_id = i.id
                LEFT JOIN progress p ON p.item_id = i.id WHERE i.id = ?1", [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).optional()?.ok_or_else(not_found)?;
        let mut archive = self.archive(&path)?;
        let mut entries = Vec::with_capacity(archive.len());
        for index in 0..archive.len() {
            let entry = archive.by_index_raw(index).map_err(invalid_epub)?;
            if entry.is_file() {
                entries.push(EpubEntry {
                    name: entry.name().map_err(invalid_epub)?.into_owned(),
                    size: entry.size(),
                });
            }
        }
        Ok(ReaderBook {
            title,
            language,
            cfi,
            entries,
        })
    }

    pub fn read_entry(&self, id: &str, entry_name: &str) -> LibraryResult<Vec<u8>> {
        let path: String = self
            .connection()?
            .query_row(
                "SELECT path FROM ebook_files WHERE item_id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(not_found)?;
        let mut archive = self.archive(&path)?;
        let entry = archive.by_name(entry_name).map_err(invalid_epub)?;
        if entry.size() > MAX_ENTRY_SIZE {
            return Err(invalid_epub(
                "EPUB entry exceeds the reader's resource size limit",
            ));
        }
        let mut bytes = Vec::new();
        entry
            .take(MAX_ENTRY_SIZE + 1)
            .read_to_end(&mut bytes)
            .map_err(invalid_epub)?;
        if bytes.len() as u64 > MAX_ENTRY_SIZE {
            return Err(invalid_epub(
                "EPUB entry exceeds the reader's resource size limit",
            ));
        }
        Ok(bytes)
    }

    pub fn save_position(&self, id: &str, position: ReadingPosition) -> LibraryResult<()> {
        if !position.cfi.starts_with("epubcfi(")
            || !position.cfi.ends_with(')')
            || !position.fraction.is_finite()
        {
            return Err(LibraryError::new(
                ErrorCode::InvalidPosition,
                "Invalid reader position",
            ));
        }
        let fraction = position.fraction.clamp(0.0, 1.0);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        if tx.execute("UPDATE items SET progress_pct = ?2, last_opened_at = ?3, status = CASE
            WHEN ?4 THEN 'finished' WHEN status = 'want' THEN 'reading' ELSE status END WHERE id = ?1",
            params![id, fraction * 100.0, now, position.finished])? == 0 {
            return Err(not_found());
        }
        tx.execute("INSERT INTO progress (item_id,cfi,updated_at) VALUES (?1,?2,?3)
            ON CONFLICT(item_id) DO UPDATE SET cfi = excluded.cfi, updated_at = excluded.updated_at",
            params![id, position.cfi, now])?;
        tx.commit()?;
        Ok(())
    }

    pub fn reader_settings(&self) -> LibraryResult<ReaderSettings> {
        let settings: Option<String> = self
            .connection()?
            .query_row(
                "SELECT value FROM settings WHERE key = 'reader'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(settings
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default())
    }

    pub fn save_reader_settings(&self, settings: ReaderSettings) -> LibraryResult<()> {
        let settings = ReaderSettings {
            font_size: settings.font_size.clamp(12, 42),
            margin: settings.margin.clamp(10, 64),
            line_height: settings.line_height.clamp(1.2, 2.2),
            ..settings
        };
        let json = serde_json::to_string(&settings)
            .map_err(|error| LibraryError::new(ErrorCode::Storage, error.to_string()))?;
        self.connection()?.execute(
            "INSERT INTO settings (key,value) VALUES ('reader',?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [json],
        )?;
        Ok(())
    }
}
