CREATE TABLE annotations (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('highlight', 'note', 'bookmark')),
    cfi_range TEXT NOT NULL,
    text TEXT NOT NULL,
    note TEXT,
    color TEXT CHECK (color IN ('yellow', 'green', 'blue', 'pink', 'purple', 'underline')),
    created_at INTEGER NOT NULL,
    UNIQUE (item_id, kind, cfi_range),
    CHECK (
        (kind = 'highlight' AND color IS NOT NULL AND note IS NULL) OR
        (kind = 'note' AND note IS NOT NULL AND color IS NULL) OR
        (kind = 'bookmark' AND note IS NULL AND color IS NULL)
    )
);
