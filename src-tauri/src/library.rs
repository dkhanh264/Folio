use crate::{epub, model::*};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
use uuid::Uuid;

pub struct Library {
    root: PathBuf,
    db: Mutex<Connection>,
}

pub fn normalize(text: &str) -> String {
    text.nfd()
        .filter(|&character| !is_combining_mark(character))
        .flat_map(|character| match character {
            'đ' | 'Đ' => 'd'.to_lowercase(),
            _ => character.to_lowercase(),
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn storage(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::Storage, detail.to_string())
}

fn unavailable(detail: impl ToString) -> LibraryError {
    LibraryError::new(ErrorCode::FileUnavailable, detail.to_string())
}

fn ensure_changed(rows: usize) -> LibraryResult<()> {
    if rows == 0 {
        return Err(LibraryError::new(
            ErrorCode::NotFound,
            "Library item no longer exists",
        ));
    }
    Ok(())
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

impl Library {
    pub fn open(root: PathBuf) -> LibraryResult<Self> {
        fs::create_dir_all(root.join("books"))?;
        fs::create_dir_all(root.join("covers"))?;
        let mut db = Connection::open(root.join("library.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        let migration = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version = migration
            .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))?
            as usize;
        let migrations = [
            include_str!("../migrations/001_library.sql"),
            include_str!("../migrations/002_reader.sql"),
            include_str!("../migrations/003_annotations.sql"),
        ];
        if version > migrations.len() {
            return Err(storage(format!(
                "Unsupported library database version {version}"
            )));
        }
        for (index, sql) in migrations.iter().enumerate().skip(version) {
            migration.execute_batch(sql)?;
            migration.pragma_update(None, "user_version", index as i64 + 1)?;
        }
        migration.commit()?;
        let library = Self {
            root,
            db: Mutex::new(db),
        };
        library.collect_garbage();
        Ok(library)
    }

    pub(crate) fn connection(&self) -> LibraryResult<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(storage)
    }

    pub fn snapshot(&self, filter: LibraryFilter) -> LibraryResult<LibrarySnapshot> {
        let db = self.connection()?;
        let total = db.query_row("SELECT count(*) FROM items", [], |row| row.get(0))?;
        let collections = db.prepare("SELECT c.id, c.name, count(ci.item_id) FROM collections c
            LEFT JOIN collection_items ci ON ci.collection_id = c.id GROUP BY c.id ORDER BY c.name_norm, c.id")?
            .query_map([], |row| Ok(Collection { id: row.get(0)?, name: row.get(1)?, book_count: row.get(2)? }))?
            .collect::<Result<_, _>>()?;
        let sort = match filter.sort {
            BookSort::Recent => "coalesce(i.last_opened_at, i.added_at) DESC, i.added_at DESC",
            BookSort::Title => "i.title_norm, i.author_norm",
            BookSort::Author => "i.author_norm = '', i.author_norm, i.title_norm",
            BookSort::Added => "i.added_at DESC",
        };
        let sql = format!("SELECT i.id, i.title, i.author, i.language, i.cover_path, i.status, i.progress_pct,
            (SELECT group_concat(ci.collection_id, ',') FROM collection_items ci WHERE ci.item_id = i.id)
            FROM items i WHERE (instr(i.title_norm, ?1) > 0 OR instr(i.author_norm, ?1) > 0)
            AND (?2 IS NULL OR i.status = ?2)
            AND (?3 IS NULL OR EXISTS (SELECT 1 FROM collection_items f WHERE f.item_id = i.id AND f.collection_id = ?3))
            ORDER BY {sort}, i.rowid DESC");
        let books = db
            .prepare(&sql)?
            .query_map(
                params![
                    normalize(&filter.query),
                    filter.status.map(BookStatus::as_str),
                    filter.collection_id
                ],
                |row| {
                    let collections: Option<String> = row.get(7)?;
                    Ok(Book {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        author: row.get(2)?,
                        language: row.get(3)?,
                        cover_key: row.get(4)?,
                        status: row.get(5)?,
                        progress_pct: row.get(6)?,
                        collection_ids: collections
                            .map(|ids| ids.split(',').map(str::to_owned).collect())
                            .unwrap_or_default(),
                    })
                },
            )?
            .collect::<Result<_, _>>()?;
        Ok(LibrarySnapshot {
            books,
            collections,
            total,
        })
    }

    #[cfg(not(target_os = "android"))]
    pub fn import(&self, source: &Path, progress: impl FnMut(u64, u64)) -> LibraryResult<()> {
        if !source
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("epub"))
        {
            return Err(LibraryError::new(
                ErrorCode::InvalidEpub,
                "Expected an EPUB file",
            ));
        }
        let source_file = File::open(source).map_err(unavailable)?;
        let attributes = source_file.metadata().map_err(unavailable)?;
        if !attributes.is_file() {
            return Err(unavailable("Expected a regular file"));
        }

        self.import_stream(source, source_file, Some(attributes.len()), progress)
    }

    // A documents provider can return a pipe with no known length or seek support.
    pub fn import_stream(
        &self,
        source: &Path,
        mut source_file: impl Read,
        expected: Option<u64>,
        mut progress: impl FnMut(u64, u64),
    ) -> LibraryResult<()> {
        let size = expected.unwrap_or(0);
        let mut copied = 0;
        let mut last_reported = 0;
        let mut temp = NamedTempFile::new_in(self.root.join("books"))?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 128 * 1024];
        progress(0, size);
        loop {
            let count = source_file.read(&mut buffer).map_err(unavailable)?;
            if count == 0 {
                break;
            }
            let chunk = &buffer[..count];
            temp.write_all(chunk)?;
            hash.update(chunk);
            copied += count as u64;
            if copied - last_reported >= 2 * 1024 * 1024 {
                progress(copied, size);
                last_reported = copied;
            }
        }
        if expected.is_some_and(|len| len != copied) {
            return Err(unavailable("File size changed during import"));
        }
        progress(copied, copied);
        let sha = hash
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        Self::reject_duplicate(&*self.connection()?, &sha)?;

        temp.rewind()?;
        let metadata = epub::read(temp.as_file_mut())?;
        let title = metadata.title.unwrap_or_else(|| {
            source
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into()
        });
        let id = Uuid::new_v4().to_string();
        let book_name = format!("{id}.epub");
        let book_path = self.root.join("books").join(&book_name);
        let cover_name = metadata.cover.as_ref().map(|_| Uuid::new_v4().to_string());
        let cover_path = cover_name
            .as_ref()
            .map(|name| self.root.join("covers").join(name));
        let mut db = self.connection()?;
        let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        Self::reject_duplicate(&transaction, &sha)?;
        transaction.execute("INSERT INTO items (id,title,title_norm,author,author_norm,language,cover_path,sha256,added_at)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![id,title,normalize(&title),metadata.author,normalize(&metadata.author),metadata.language,cover_name,sha,now()])?;
        transaction.execute(
            "INSERT INTO ebook_files (item_id,path,format,size) VALUES (?1,?2,'epub',?3)",
            params![id, book_name, i64::try_from(copied).map_err(storage)?],
        )?;

        persist(temp, &book_path)?;
        if let (Some(path), Some(cover)) = (&cover_path, metadata.cover)
            && let Err(error) = self.save_cover(path, &cover)
        {
            let _ = fs::remove_file(&book_path);
            return Err(error);
        }
        if let Err(error) = transaction.commit() {
            let _ = fs::remove_file(book_path);
            if let Some(path) = cover_path {
                let _ = fs::remove_file(path);
            }
            return Err(error.into());
        }
        Ok(())
    }

    fn reject_duplicate(db: &Connection, sha: &str) -> LibraryResult<()> {
        let duplicate: Option<String> = db
            .query_row("SELECT title FROM items WHERE sha256 = ?1", [sha], |row| {
                row.get(0)
            })
            .optional()?;
        if let Some(title) = duplicate {
            return Err(LibraryError::new(ErrorCode::Duplicate, title));
        }
        Ok(())
    }

    fn save_cover(&self, path: &Path, cover: &epub::Cover) -> LibraryResult<()> {
        let mut temp = NamedTempFile::new_in(self.root.join("covers"))?;
        temp.write_all(&cover.bytes)?;
        persist(temp, path)
    }

    pub fn cover(&self, id: &str) -> LibraryResult<Option<String>> {
        let name: Option<String> = self
            .connection()?
            .query_row("SELECT cover_path FROM items WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?
            .flatten();
        let Some(path) = name
            .as_deref()
            .and_then(|name| self.managed_path("covers", name))
        else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        match File::open(path) {
            Ok(file) => {
                file.take(epub::COVER_LIMIT + 1).read_to_end(&mut bytes)?;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        }
        if bytes.len() as u64 > epub::COVER_LIMIT {
            return Ok(None);
        }
        let cover = epub::Cover::from_bytes(bytes)?;
        Ok(Some(format!(
            "data:{};base64,{}",
            cover.mime,
            STANDARD.encode(cover.bytes)
        )))
    }

    #[cfg(not(target_os = "android"))]
    pub fn replace_cover(&self, id: &str, source: &Path) -> LibraryResult<()> {
        self.replace_cover_stream(id, File::open(source).map_err(unavailable)?)
    }

    pub fn replace_cover_stream(&self, id: &str, source: impl Read) -> LibraryResult<()> {
        let mut bytes = Vec::new();
        source
            .take(epub::COVER_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(unavailable)?;
        if bytes.len() as u64 > epub::COVER_LIMIT {
            return Err(LibraryError::new(
                ErrorCode::InvalidCover,
                "Cover exceeds 16 MiB",
            ));
        }
        let cover = epub::Cover::from_bytes(bytes)?;
        let name = Uuid::new_v4().to_string();
        let path = self.root.join("covers").join(&name);
        {
            let mut db = self.connection()?;
            let tx = db.transaction()?;
            let old: Option<String> = tx
                .query_row("SELECT cover_path FROM items WHERE id = ?1", [id], |row| {
                    row.get(0)
                })
                .optional()?
                .flatten();
            ensure_changed(tx.execute(
                "UPDATE items SET cover_path = ?2 WHERE id = ?1",
                params![id, name],
            )?)?;
            queue_deletion(&tx, "covers", old.as_deref())?;
            self.save_cover(&path, &cover)?;
            if let Err(error) = tx.commit() {
                let _ = fs::remove_file(path);
                return Err(error.into());
            }
        }
        self.collect_garbage();
        Ok(())
    }

    pub fn update(&self, book: BookUpdate) -> LibraryResult<()> {
        let title = book.title.trim();
        if title.is_empty() {
            return Err(LibraryError::new(
                ErrorCode::EmptyTitle,
                "A title is required",
            ));
        }
        let author = book.author.trim();
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        ensure_changed(tx.execute(
            "UPDATE items SET title = ?2, title_norm = ?3, author = ?4, author_norm = ?5,
            language = ?6, status = ?7 WHERE id = ?1",
            params![
                book.id,
                title,
                normalize(title),
                author,
                normalize(author),
                book.language.trim(),
                book.status.as_str()
            ],
        )?)?;
        tx.execute(
            "DELETE FROM collection_items WHERE item_id = ?1",
            [&book.id],
        )?;
        for collection in book.collection_ids {
            tx.execute(
                "INSERT INTO collection_items (collection_id,item_id) VALUES (?1,?2)
                ON CONFLICT(collection_id,item_id) DO NOTHING",
                params![collection, book.id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> LibraryResult<()> {
        {
            let mut db = self.connection()?;
            let tx = db.transaction()?;
            let paths = tx.query_row("SELECT e.path, i.cover_path FROM items i JOIN ebook_files e ON e.item_id = i.id WHERE i.id = ?1", [id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))).optional()?;
            if let Some((book, cover)) = paths {
                queue_deletion(&tx, "books", Some(&book))?;
                queue_deletion(&tx, "covers", cover.as_deref())?;
            }
            ensure_changed(tx.execute("DELETE FROM items WHERE id = ?1", [id])?)?;
            tx.commit()?;
        }
        self.collect_garbage();
        Ok(())
    }

    pub fn save_collection(&self, id: Option<&str>, name: &str) -> LibraryResult<String> {
        let name = name.trim();
        let normalized = normalize(name);
        if normalized.is_empty() {
            return Err(LibraryError::new(
                ErrorCode::EmptyCollection,
                "A collection name is required",
            ));
        }
        let db = self.connection()?;
        let used: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM collections WHERE name_norm = ?1 AND (?2 IS NULL OR id != ?2))", params![normalized,id], |row| row.get(0))?;
        if used {
            return Err(LibraryError::new(ErrorCode::DuplicateCollection, name));
        }
        if let Some(id) = id {
            ensure_changed(db.execute(
                "UPDATE collections SET name = ?2, name_norm = ?3 WHERE id = ?1",
                params![id, name, normalized],
            )?)?;
            return Ok(id.to_owned());
        }
        let id = Uuid::new_v4().to_string();
        db.execute(
            "INSERT INTO collections (id,name,name_norm) VALUES (?1,?2,?3)",
            params![id, name, normalized],
        )?;
        Ok(id)
    }

    pub fn delete_collection(&self, id: &str) -> LibraryResult<()> {
        ensure_changed(
            self.connection()?
                .execute("DELETE FROM collections WHERE id = ?1", [id])?,
        )
    }

    pub(crate) fn managed_path(&self, folder: &str, file: &str) -> Option<PathBuf> {
        let mut parts = Path::new(file).components();
        match (parts.next(), parts.next()) {
            (Some(Component::Normal(name)), None) => Some(self.root.join(folder).join(name)),
            _ => None,
        }
    }

    fn collect_garbage(&self) {
        let Ok(db) = self.connection() else {
            return;
        };
        let Ok(mut query) = db.prepare("SELECT folder, path FROM pending_deletions") else {
            return;
        };
        let Ok(rows) = query.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        }) else {
            return;
        };
        let pending: Vec<_> = rows.filter_map(Result::ok).collect();
        drop(query);
        for (folder, file) in pending {
            let Some(path) = self.managed_path(&folder, &file) else {
                continue;
            };
            let removed = fs::remove_file(path);
            if removed.is_ok()
                || removed.is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
            {
                let _ = db.execute(
                    "DELETE FROM pending_deletions WHERE folder = ?1 AND path = ?2",
                    params![folder, file],
                );
            }
        }
    }
}

fn persist(temp: NamedTempFile, path: &Path) -> LibraryResult<()> {
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path).map_err(storage)?;
    Ok(())
}

fn queue_deletion(tx: &Transaction<'_>, folder: &str, path: Option<&str>) -> LibraryResult<()> {
    if let Some(path) = path {
        tx.execute(
            "INSERT OR IGNORE INTO pending_deletions (folder,path) VALUES (?1,?2)",
            params![folder, path],
        )?;
    }
    Ok(())
}
