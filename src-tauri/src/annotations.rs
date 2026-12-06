use crate::{
    library::{Library, now},
    model::*,
};
use rusqlite::{
    OptionalExtension, Row, params,
    types::{FromSql, FromSqlError, FromSqlResult, ValueRef},
};
use serde::de::{DeserializeOwned, IntoDeserializer};
use uuid::Uuid;

fn read_enum<T: DeserializeOwned>(value: &str) -> Result<T, FromSqlError> {
    T::deserialize(value.into_deserializer())
        .map_err(|_: serde::de::value::Error| FromSqlError::InvalidType)
}

impl FromSql for AnnotationKind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        read_enum(value.as_str()?)
    }
}

impl FromSql for HighlightStyle {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        read_enum(value.as_str()?)
    }
}

fn row_annotation(row: &Row<'_>) -> rusqlite::Result<Annotation> {
    Ok(Annotation {
        id: row.get(0)?,
        annotation: AnnotationDraft {
            kind: row.get(1)?,
            cfi: row.get(2)?,
            text: row.get(3)?,
            note: row.get(4)?,
            color: row.get(5)?,
        },
        created_at: row.get(6)?,
    })
}

fn not_found() -> LibraryError {
    LibraryError::new(
        ErrorCode::NotFound,
        "The book or annotation no longer exists",
    )
}

impl Library {
    pub fn list_annotations(&self, id: &str) -> LibraryResult<Vec<Annotation>> {
        let db = self.connection()?;
        let mut statement = db.prepare(
            "SELECT id, kind, cfi_range, text, note, color, created_at
             FROM annotations WHERE item_id = ?1 ORDER BY created_at DESC, id",
        )?;
        let annotations = statement
            .query_map([id], row_annotation)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(annotations)
    }

    pub fn save_annotation(&self, id: &str, draft: AnnotationDraft) -> LibraryResult<Annotation> {
        let text = draft.text.trim();
        let note = draft.note.as_deref().map(str::trim);
        let kind = match (draft.kind, draft.color, note) {
            (AnnotationKind::Highlight, Some(_), None) if !text.is_empty() => Some("highlight"),
            (AnnotationKind::Note, None, Some(note)) if !text.is_empty() && !note.is_empty() => {
                Some("note")
            }
            (AnnotationKind::Bookmark, None, None) => Some("bookmark"),
            _ => None,
        };
        let kind = kind
            .filter(|_| {
                draft.cfi.starts_with("epubcfi(") && draft.cfi.ends_with(')') && draft.cfi.len() > 9
            })
            .ok_or_else(|| LibraryError::new(ErrorCode::InvalidAnnotation, "Invalid annotation"))?;
        let color = draft.color.map(|style| match style {
            HighlightStyle::Yellow => "yellow",
            HighlightStyle::Green => "green",
            HighlightStyle::Blue => "blue",
            HighlightStyle::Pink => "pink",
            HighlightStyle::Purple => "purple",
            HighlightStyle::Underline => "underline",
        });
        self.connection()?
            .query_row(
                "INSERT INTO annotations (id, item_id, kind, cfi_range, text, note, color, created_at)
                 SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8 FROM items WHERE id = ?2
                 ON CONFLICT (item_id, kind, cfi_range) DO UPDATE
                 SET text = excluded.text, note = excluded.note, color = excluded.color
                 RETURNING id, kind, cfi_range, text, note, color, created_at",
                params![Uuid::new_v4().to_string(), id, kind, draft.cfi, text, note, color, now()],
                row_annotation,
            )
            .optional()?
            .ok_or_else(not_found)
    }

    pub fn delete_annotation(&self, id: &str, annotation_id: &str) -> LibraryResult<()> {
        let rows = self.connection()?.execute(
            "DELETE FROM annotations WHERE item_id = ?1 AND id = ?2",
            [id, annotation_id],
        )?;
        if rows == 0 {
            return Err(not_found());
        }
        Ok(())
    }
}
