//! Saved notes available to the rede chat tools. Reads only the saved note
//! documents and their current sections; never drafts, versions or assessments.
use std::sync::OnceLock;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// Cap on notes loaded into one turn's context.
pub(super) const LOAD_NOTES_CAP: usize = 50;

/// One saved note offered to the tools. `body` stays in memory for this turn.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub course: String,
    pub body: String,
    #[serde(skip)]
    lower_title: OnceLock<String>,
    #[serde(skip)]
    lower_body: OnceLock<String>,
}

impl Note {
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        course: impl Into<String>,
        body: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            course: course.into(),
            body: body.into(),
            lower_title: OnceLock::new(),
            lower_body: OnceLock::new(),
        }
    }

    pub fn chars(&self) -> usize {
        self.body.chars().count()
    }

    pub(super) fn lower(&self) -> (&str, &str) {
        let title = self.lower_title.get_or_init(|| self.title.to_lowercase());
        let body = self.lower_body.get_or_init(|| self.body.to_lowercase());
        (title, body)
    }
}

impl Clone for Note {
    fn clone(&self) -> Self {
        Self::new(self.id.clone(), self.title.clone(), self.course.clone(), self.body.clone())
    }
}

/// Saved notes from this thread, or from other threads in the same course, newest first.
pub fn load_notes(conn: &Connection, thread_id: &str, course_id: &str) -> Vec<Note> {
    load_notes_inner(conn, thread_id, course_id).unwrap_or_default()
}

fn load_notes_inner(conn: &Connection, thread_id: &str, _course_id: &str) -> rusqlite::Result<Vec<Note>> {
    let metadata: Option<String> = conn
        .query_row("SELECT metadata FROM rede_threads WHERE id=?1", [thread_id], |row| row.get(0))
        .optional()?;
    let Some(metadata) = metadata else {
        return Ok(Vec::new());
    };
    let own_course = serde_json::from_str::<serde_json::Value>(&metadata)
        .ok()
        .and_then(|value| value.get("course").and_then(serde_json::Value::as_str).map(str::to_owned));
    let effective = own_course.as_deref().filter(|course| !course.is_empty()).unwrap_or("");
    let mut statement = conn.prepare(
        "SELECT d.document_id,d.title,COALESCE(json_extract(rt.metadata,'$.course'),''),
                COALESCE((SELECT MAX(v.saved_at) FROM rede_study_versions v WHERE v.document_id=d.document_id),0) AS newest
         FROM rede_study_documents d
         LEFT JOIN rede_threads rt ON rt.id=d.thread_id
         WHERE (d.thread_id=?1 OR (?2<>'' AND json_extract(rt.metadata,'$.course')=?2))
           AND EXISTS (SELECT 1 FROM rede_study_sections s WHERE s.document_id=d.document_id AND trim(s.markdown)<>'')
         ORDER BY newest DESC, COALESCE(rt.position,2147483647) ASC, d.document_id DESC
         LIMIT ?3",
    )?;
    let rows = statement.query_map(params![thread_id, effective, LOAD_NOTES_CAP as i64], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut sections =
        conn.prepare_cached("SELECT markdown FROM rede_study_sections WHERE document_id=?1 ORDER BY ordinal")?;
    let mut notes = Vec::new();
    for row in rows {
        let (id, title, course) = row?;
        let body: String = sections
            .query_map([id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<String>>()?;
        if body.trim().is_empty() {
            continue;
        }
        notes.push(Note::new(id.to_string(), title, course, body));
    }
    Ok(notes)
}
