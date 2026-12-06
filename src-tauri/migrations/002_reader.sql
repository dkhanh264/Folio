CREATE TABLE progress (
    item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    cfi TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
