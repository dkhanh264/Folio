CREATE TABLE items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    title_norm TEXT NOT NULL,
    author TEXT NOT NULL,
    author_norm TEXT NOT NULL,
    language TEXT NOT NULL,
    cover_path TEXT,
    sha256 TEXT NOT NULL UNIQUE,
    added_at INTEGER NOT NULL,
    last_opened_at INTEGER,
    status TEXT NOT NULL DEFAULT 'want' CHECK (status IN ('want', 'reading', 'finished')),
    progress_pct REAL NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100)
);

CREATE TABLE ebook_files (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    format TEXT NOT NULL CHECK (format = 'epub'),
    size INTEGER NOT NULL CHECK (size >= 0)
);

CREATE TABLE collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE
);

CREATE TABLE collection_items (
    collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
    item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, item_id)
) WITHOUT ROWID;

CREATE INDEX collection_items_by_book ON collection_items(item_id);

CREATE TABLE pending_deletions (
    folder TEXT NOT NULL CHECK (folder IN ('books', 'covers')),
    path TEXT NOT NULL,
    PRIMARY KEY (folder, path)
) WITHOUT ROWID;
