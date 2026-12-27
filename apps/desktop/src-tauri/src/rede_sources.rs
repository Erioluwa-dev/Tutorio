//! Course-scoped, revisioned source text and local passage retrieval.
use crate::{study, workspace::Workspace};
use contracts::{ConceptId, CourseId};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[cfg(test)]
mod tests;

type Result<T> = std::result::Result<T, String>;
static SOURCE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub enabled: bool,
    pub revision: i64,
    pub sections: usize,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub source_id: String,
    pub revision: i64,
    pub position: usize,
    pub title: String,
    pub kind: String,
    pub section: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PassageRef {
    pub source_id: String,
    pub revision: i64,
    pub position: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Retrieval {
    pub passages: Vec<Passage>,
    pub missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    pub status: String,
    pub title: String,
    pub section: String,
    pub text: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicCoverage {
    pub topic: String,
    pub passages: usize,
    pub sources: usize,
    pub missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub title: String,
    pub topics: Vec<TopicCoverage>,
    pub ready: bool,
}

fn db(ws: &Workspace) -> Result<Connection> {
    ws.connection()
}
fn guard(ws: &Workspace, course: CourseId) -> Result<()> {
    ws.course(course)?;
    if study::running_mock_strict(&db(ws)?)? {
        return Err("A mock exam is running. Sources are available after it ends.".into());
    }
    Ok(())
}
fn now() -> Result<String> {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(|e| e.to_string())
}
fn clean_kind(kind: &str) -> Result<&str> {
    match kind {
        "material" | "past_paper" | "note" => Ok(kind),
        _ => Err("Choose material, past_paper or note.".into()),
    }
}
fn changed_text(text: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err("Source text cannot be blank.".into());
    }
    if text.chars().count() > 400_000 {
        return Err("Source text must be at most 400,000 characters.".into());
    }
    Ok(())
}
fn title_ok(title: &str) -> Result<String> {
    let title = title.trim();
    let count = title.chars().count();
    if !(1..=160).contains(&count) {
        return Err("Enter a source title between 1 and 160 characters.".into());
    }
    Ok(title.to_owned())
}
fn source_id() -> String {
    format!(
        "source:{}:{}",
        OffsetDateTime::now_utc().unix_timestamp_nanos(),
        SOURCE_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}
fn passage_from(row: &rusqlite::Row<'_>) -> rusqlite::Result<Passage> {
    Ok(Passage {
        source_id: row.get(0)?,
        revision: row.get(1)?,
        position: row.get::<_, i64>(2)? as usize,
        title: row.get(3)?,
        kind: row.get(4)?,
        section: row.get(5)?,
        text: row.get(6)?,
    })
}
fn list_inner(conn: &Connection, course: CourseId) -> Result<Vec<Source>> {
    let mut q = conn.prepare("SELECT s.id,s.title,s.kind,s.enabled,s.revision,s.updated_at,COUNT(DISTINCT p.section) FROM rede_sources s LEFT JOIN rede_source_passages p ON p.source_id=s.id AND p.revision=s.revision WHERE s.course_id=?1 AND s.removed=0 GROUP BY s.id ORDER BY s.title COLLATE NOCASE,s.id").map_err(storage)?;
    q.query_map([course.to_string()], |r| {
        Ok(Source {
            id: r.get(0)?,
            title: r.get(1)?,
            kind: r.get(2)?,
            enabled: r.get::<_, i64>(3)? != 0,
            revision: r.get(4)?,
            updated_at: r.get(5)?,
            sections: r.get::<_, i64>(6)? as usize,
        })
    })
    .map_err(storage)?
    .collect::<std::result::Result<Vec<_>, _>>()
    .map_err(storage)
}
fn storage(e: impl std::fmt::Display) -> String {
    format!("Source storage error: {e}")
}

pub fn rede_sources_impl(ws: &Workspace, course_id: CourseId) -> Result<Vec<Source>> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    list_inner(&db(ws)?, course_id)
}

pub fn rede_source_add_impl(
    ws: &Workspace,
    course_id: CourseId,
    title: String,
    kind: String,
    text: String,
) -> Result<Source> {
    guard(ws, course_id)?;
    let title = title_ok(&title)?;
    let kind = clean_kind(&kind)?;
    changed_text(&text)?;
    let id = source_id();
    let timestamp = now()?;
    let mut conn = db(ws)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    tx.execute("INSERT INTO rede_sources(id,course_id,title,kind,enabled,revision,updated_at,content) VALUES(?1,?2,?3,?4,1,1,?5,?6)",params![id,course_id.to_string(),title,kind,timestamp,text]).map_err(storage)?;
    write_revision(&tx, &id, 1, &title, kind, &text)?;
    tx.commit().map_err(storage)?;
    list_inner(&db(ws)?, course_id)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "Source was not saved.".into())
}

pub fn rede_source_update_impl(
    ws: &Workspace,
    course_id: CourseId,
    source_id: String,
    title: Option<String>,
    text: Option<String>,
    enabled: Option<bool>,
) -> Result<Source> {
    guard(ws, course_id)?;
    let mut conn = db(ws)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    let old: Option<(String,String,i64,i64,String)>=tx.query_row("SELECT title,kind,revision,enabled,content FROM rede_sources WHERE id=?1 AND course_id=?2 AND removed=0",params![source_id,course_id.to_string()],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(storage)?;
    let (old_title, kind, revision, old_enabled, old_content) =
        old.ok_or("Source could not be found.")?;
    if kind == "guide" && (text.is_some() || title.is_some()) {
        return Err("Guide sources can only be enabled or disabled.".into());
    }
    let title = title
        .map(|t| title_ok(&t))
        .transpose()?
        .unwrap_or(old_title);
    let mut new_revision = revision;
    let mut next_content = old_content;
    if let Some(text) = text {
        changed_text(&text)?;
        if next_content != text {
            new_revision += 1;
            write_revision(&tx, &source_id, new_revision, &title, &kind, &text)?;
            next_content = text;
        }
    }
    if kind != "guide" && revision == new_revision {
        tx.execute(
            "UPDATE rede_source_passages SET title=?1 WHERE source_id=?2 AND revision=?3",
            params![title, source_id, revision],
        )
        .map_err(storage)?;
        tx.execute(
            "UPDATE rede_source_fts SET title=?1 WHERE source_id=?2 AND revision=?3",
            params![title, source_id, revision],
        )
        .map_err(storage)?;
    }
    let enabled = enabled
        .map(|value| if value { 1 } else { 0 })
        .unwrap_or(old_enabled);
    tx.execute("UPDATE rede_sources SET title=?1,enabled=?2,revision=?3,updated_at=?4,content=?5 WHERE id=?6",params![title,enabled,new_revision,now()?,next_content,source_id]).map_err(storage)?;
    tx.commit().map_err(storage)?;
    list_inner(&db(ws)?, course_id)?
        .into_iter()
        .find(|s| s.id == source_id)
        .ok_or_else(|| "Source was not saved.".into())
}

pub fn rede_source_remove_impl(
    ws: &Workspace,
    course_id: CourseId,
    source_id: String,
) -> Result<()> {
    guard(ws, course_id)?;
    let mut conn = db(ws)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    let kind: Option<String> = tx
        .query_row(
            "SELECT kind FROM rede_sources WHERE id=?1 AND course_id=?2 AND removed=0",
            params![source_id, course_id.to_string()],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage)?;
    let kind = kind.ok_or("Source could not be found.")?;
    if kind == "guide" {
        return Err("Guides are managed by the saved study guide.".into());
    }
    tx.execute(
        "DELETE FROM rede_source_fts WHERE source_id=?1",
        [&source_id],
    )
    .map_err(storage)?;
    tx.execute(
        "DELETE FROM rede_source_passages WHERE source_id=?1",
        [&source_id],
    )
    .map_err(storage)?;
    tx.execute(
        "UPDATE rede_sources SET removed=1,enabled=0,content='' WHERE id=?1",
        [&source_id],
    )
    .map_err(storage)?;
    tx.commit().map_err(storage)
}

fn write_revision(
    conn: &Connection,
    id: &str,
    revision: i64,
    title: &str,
    kind: &str,
    text: &str,
) -> Result<()> {
    conn.execute("DELETE FROM rede_source_fts WHERE source_id=?1", [id]).map_err(storage)?;
    let chunks = split(text);
    if chunks.is_empty() {
        return Err("Source text cannot be blank.".into());
    }
    for (position, (section, body)) in chunks.into_iter().enumerate() {
        conn.execute("INSERT INTO rede_source_passages(source_id,revision,position,title,kind,section,text) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![id,revision,position as i64,title,kind,section,body]).map_err(storage)?;
        conn.execute("INSERT INTO rede_source_fts(source_id,revision,position,title,section,body) VALUES(?1,?2,?3,?4,?5,?6)",params![id,revision,position as i64,title,section,body]).map_err(storage)?;
    }
    Ok(())
}

fn split(text: &str) -> Vec<(String, String)> {
    let mut sections: Vec<(String, Vec<String>)> = Vec::new();
    let mut section = String::new();
    let mut para = Vec::new();
    let mut fence: Option<&str> = None;
    let mut math = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if fence.is_some() || math {
            para.push(line.to_owned());
            if let Some(mark) = fence {
                if trimmed.starts_with(mark) {
                    fence = None;
                }
            } else if trimmed.contains("$$") {
                math = false;
            }
            continue;
        }
        if trimmed.starts_with("```") {
            fence = Some("```");
            para.push(line.to_owned());
            continue;
        }
        if trimmed.starts_with("~~~") {
            fence = Some("~~~");
            para.push(line.to_owned());
            continue;
        }
        if trimmed.starts_with("$$") {
            math = true;
            para.push(line.to_owned());
            if trimmed.matches("$$").count() >= 2 && trimmed != "$$" {
                math = false;
            }
            continue;
        }
        if trimmed.starts_with('#')
            && trimmed.chars().take_while(|c| *c == '#').count() <= 6
            && trimmed
                .chars()
                .nth(trimmed.chars().take_while(|c| *c == '#').count())
                .is_some_and(char::is_whitespace)
        {
            flush_para(&mut sections, &section, &mut para);
            section = trimmed.trim_start_matches('#').trim().to_owned();
            continue;
        }
        if trimmed.is_empty() {
            flush_para(&mut sections, &section, &mut para);
        } else {
            para.push(line.to_owned());
        }
    }
    flush_para(&mut sections, &section, &mut para);
    let mut out = Vec::new();
    for (heading, paras) in sections {
        let mut buf = String::new();
        for p in paras {
            for part in bounded(&p) {
                if !buf.is_empty() && buf.chars().count() + 2 + part.chars().count() > 800 {
                    out.push((heading.clone(), std::mem::take(&mut buf)));
                }
                if !buf.is_empty() {
                    buf.push_str("\n\n");
                }
                buf.push_str(&part);
            }
        }
        if !buf.is_empty() {
            out.push((heading, buf));
        }
    }
    out
}
fn flush_para(sections: &mut Vec<(String, Vec<String>)>, section: &str, para: &mut Vec<String>) {
    if para.is_empty() {
        return;
    }
    let value = para.join("\n");
    para.clear();
    if let Some((last_heading, last)) = sections.last_mut() {
        if last_heading == section {
            last.push(value);
            return;
        }
    }
    sections.push((section.to_owned(), vec![value]));
}
fn bounded(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while rest.chars().count() > 800 {
        let end = rest.char_indices().nth(800).map(|(i, _)| i).unwrap_or(rest.len());
        let prefix = &rest[..end];
        let cut = prefix.rfind('\n').map(|i| i + 1)
            .or_else(|| prefix.char_indices().rev().find(|(_, c)| c.is_whitespace()).map(|(i, c)| i + c.len_utf8()))
            .filter(|&i| i > 0).unwrap_or(end);
        out.push(rest[..cut].to_owned());
        rest = &rest[cut..];
    }
    if !rest.is_empty() { out.push(rest.to_owned()); }
    out
}

fn tokens(text: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "a", "about", "above", "after", "again", "all", "also", "am", "an", "and", "any", "are",
        "as", "at", "be", "because", "been", "before", "being", "below", "between", "both", "but",
        "by", "can", "could", "did", "do", "does", "doing", "down", "during", "each", "few", "for",
        "from", "further", "had", "has", "have", "he", "her", "here", "hers", "him", "his", "how",
        "i", "if", "in", "into", "is", "it", "its", "just", "me", "more", "most", "my", "no",
        "nor", "not", "now", "of", "off", "on", "once", "only", "or", "other", "our", "out",
        "over", "own", "same", "she", "should", "so", "some", "such", "than", "that", "the",
        "their", "them", "then", "there", "these", "they", "this", "those", "through", "to", "too",
        "under", "until", "up", "very", "was", "we", "were", "what", "when", "where", "which",
        "while", "who", "why", "will", "with", "would", "you", "your",
    ];
    let mut seen = HashSet::new();
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .filter(|w| !STOP.contains(&w.as_str()) && seen.insert(w.clone()))
        .collect()
}
fn phrase_tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}
fn has_phrase(text: &str, phrase: &[String]) -> bool {
    let words = phrase_tokens(text);
    !phrase.is_empty() && words.windows(phrase.len()).any(|part| part == phrase)
}
fn fts_query(words: &[String]) -> String {
    words
        .iter()
        .map(|w| format!("\"{}\"", w.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// Whether a passage counts as evidence for a topic. Coverage, generation and saving all use this one rule, so a topic
/// shown as covered cannot be refused when the exam is saved.
pub(crate) fn matches_topic(p: &Passage, topic: &str) -> bool {
    let words = tokens(topic);
    !words.is_empty() && relevant(p, &words, has_phrase(&format!("{} {} {}", p.title, p.section, p.text), &phrase_tokens(topic)))
}
fn relevant_text(text: &str, words: &[String], topic_match: bool) -> bool {
    let content = tokens(text);
    words.iter().filter(|w| content.contains(w)).count() * 2 >= words.len() || topic_match
}
fn relevant(p: &Passage, words: &[String], topic_match: bool) -> bool {
    relevant_text(&format!("{} {} {}", p.title, p.section, p.text), words, topic_match)
}

pub fn rede_retrieve_impl(
    ws: &Workspace,
    course_id: CourseId,
    query: String,
    topic: Option<String>,
    source_ids: Option<Vec<String>>,
) -> Result<Retrieval> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    let words = tokens(&query);
    if words.is_empty() {
        return Ok(Retrieval {
            passages: vec![],
            missing: true,
        });
    }
    let topic_words = topic.as_deref().map(phrase_tokens).unwrap_or_default();
    let conn = db(ws)?;
    let mut sql = String::from(
        "SELECT p.source_id,p.revision,p.position,p.title,p.kind,p.section,p.text,bm25(rede_source_fts,0.0,0.0,0.0,5.0,3.0,1.0) score FROM rede_source_fts JOIN rede_source_passages p ON p.source_id=rede_source_fts.source_id AND p.revision=rede_source_fts.revision AND p.position=rede_source_fts.position JOIN rede_sources s ON s.id=p.source_id WHERE rede_source_fts MATCH ?1 AND s.course_id=?2 AND s.enabled=1 AND s.removed=0 AND s.revision=p.revision",
    );
    let mut args: Vec<rusqlite::types::Value> =
        vec![fts_query(&words).into(), course_id.to_string().into()];
    if let Some(ids) = source_ids {
        if ids.is_empty() {
            return Ok(Retrieval {
                passages: vec![],
                missing: true,
            });
        }
        sql.push_str(" AND s.id IN (");
        for (i, id) in ids.iter().enumerate() {
            if i > 0 {
                sql.push(',')
            }
            sql.push('?');
            sql.push_str(&(args.len() + 1).to_string());
            args.push(id.clone().into());
        }
        sql.push(')');
    }
    sql.push_str(" ORDER BY score LIMIT 50");
    let mut stmt = conn.prepare(&sql).map_err(storage)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(args), |r| {
            Ok((passage_from(r)?, r.get::<_, f64>(7)?))
        })
        .map_err(storage)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(storage)?;
    let mut ranked = rows
        .into_iter()
        .map(|(p, score)| {
            let topic_match = has_phrase(
                &format!("{} {} {}", p.title, p.section, p.text),
                &topic_words,
            );
            (p, score, topic_match)
        })
        .collect::<Vec<_>>();
    ranked.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.total_cmp(&b.1)));
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (p, _, topic_match) in ranked {
        if !relevant(&p, &words, topic_match) {
            continue;
        }
        let key = p.text.to_lowercase();
        if seen.insert(key) {
            out.push(p);
            if out.len() == 6 {
                break;
            }
        }
    }
    let missing = out.is_empty();
    Ok(Retrieval {
        passages: out,
        missing,
    })
}

fn sync_guides(ws: &Workspace, course: CourseId) -> Result<()> {
    let mut conn = db(ws)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage)?;
    let guides = study::indexed_guides_from_connection(&tx, course, String::new())?;
    let current: HashSet<String> = guides.iter().map(|g| g.id.clone()).collect();
    let mut q = tx
        .prepare("SELECT id FROM rede_sources WHERE course_id=?1 AND kind='guide' AND removed=0")
        .map_err(storage)?;
    let old = q
        .query_map([course.to_string()], |r| r.get::<_, String>(0))
        .map_err(storage)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(storage)?;
    drop(q);
    for id in old {
        if !current.contains(&id) {
            tx.execute("DELETE FROM rede_source_fts WHERE source_id=?1", [&id])
                .map_err(storage)?;
            tx.execute(
                "UPDATE rede_sources SET removed=1 WHERE id=?1",
                [&id],
            )
            .map_err(storage)?;
        }
    }
    for guide in guides {
        let old:Option<(i64,String,String,i64)>=tx.query_row("SELECT revision,content,title,removed FROM rede_sources WHERE id=?1 AND course_id=?2",params![guide.id,course.to_string()],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(storage)?;
        if let Some((revision, content, previous_title, removed)) = old {
            let next_revision = if content == guide.text && removed == 0 {
                revision
            } else {
                revision + 1
            };
            if next_revision != revision {
                write_revision(
                    &tx,
                    &guide.id,
                    next_revision,
                    &guide.title,
                    "guide",
                    &guide.text,
                )?;
            } else if previous_title != guide.title {
                tx.execute(
                    "UPDATE rede_source_passages SET title=?1 WHERE source_id=?2 AND revision=?3",
                    params![guide.title, guide.id, revision],
                )
                .map_err(storage)?;
                tx.execute(
                    "UPDATE rede_source_fts SET title=?1 WHERE source_id=?2 AND revision=?3",
                    params![guide.title, guide.id, revision],
                )
                .map_err(storage)?;
            }
            if next_revision != revision || previous_title != guide.title || removed != 0 {
                tx.execute(
                    "UPDATE rede_sources SET title=?1,revision=?2,content=?3,updated_at=?4,removed=0 WHERE id=?5",
                    params![guide.title, next_revision, guide.text, now()?, guide.id],
                ).map_err(storage)?;
            }
        } else {
            let text = if guide.text.trim().is_empty() {
                guide.title.clone()
            } else {
                guide.text.clone()
            };
            tx.execute("INSERT INTO rede_sources(id,course_id,title,kind,enabled,revision,updated_at,content) VALUES(?1,?2,?3,'guide',1,1,?4,?5) ON CONFLICT(id) DO UPDATE SET title=excluded.title,enabled=1,revision=1,removed=0,updated_at=excluded.updated_at,content=excluded.content",params![guide.id,course.to_string(),guide.title,now()?,text]).map_err(storage)?;
            write_revision(&tx, &guide.id, 1, &guide.title, "guide", &text)?;
        }
    }
    tx.commit().map_err(storage)
}

pub fn rede_citation_open_impl(
    ws: &Workspace,
    course_id: CourseId,
    source_id: String,
    revision: i64,
    position: usize,
) -> Result<Citation> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    let conn = db(ws)?;
    let source: Option<(String, String, i64, i64, i64)> = conn
        .query_row(
            "SELECT title,kind,revision,removed,enabled FROM rede_sources WHERE id=?1 AND course_id=?2",
            params![source_id, course_id.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(storage)?;
    let (title, _, latest, removed, enabled) = source.ok_or("Source could not be found.")?;
    if removed == 0 && enabled == 0 { return Err("This source is disabled. Enable it to open the citation.".into()); }
    let original:Option<(String,String)>=conn.query_row("SELECT section,text FROM rede_source_passages WHERE source_id=?1 AND revision=?2 AND position=?3",params![source_id,revision,position as i64],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?;
    if removed != 0 {
        return Ok(Citation {
            status: "removed".into(),
            title,
            section: String::new(),
            text: None,
        });
    }
    let Some((old_section, old_text)) = original else {
        return Ok(Citation {
            status: "removed".into(),
            title,
            section: String::new(),
            text: None,
        });
    };
    let same:Option<(String,String)>=conn.query_row("SELECT section,text FROM rede_source_passages WHERE source_id=?1 AND revision=?2 AND text=?3 LIMIT 1",params![source_id,latest,old_text],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?;
    if latest == revision {
        Ok(Citation {
            status: "current".into(),
            title,
            section: old_section,
            text: Some(old_text),
        })
    } else if let Some((section, text)) = same {
        Ok(Citation {
            status: "current".into(),
            title,
            section,
            text: Some(text),
        })
    } else {
        Ok(Citation {
            status: "changed".into(),
            title,
            section: old_section,
            text: Some(old_text),
        })
    }
}

pub fn load(ws: &Workspace, course_id: CourseId, refs: &[PassageRef]) -> Result<Vec<Passage>> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    if refs.len() > 6 {
        return Err("Choose at most six passages.".into());
    }
    let mut unique = HashSet::new();
    if refs.iter().any(|r| !unique.insert(r)) {
        return Err("Duplicate passage references are not allowed.".into());
    }
    let conn = db(ws)?;
    let mut out = Vec::new();
    for reference in refs {
        let passage:Option<Passage>=conn.query_row("SELECT p.source_id,p.revision,p.position,p.title,p.kind,p.section,p.text FROM rede_source_passages p JOIN rede_sources s ON s.id=p.source_id WHERE s.course_id=?1 AND s.id=?2 AND s.enabled=1 AND s.removed=0 AND s.revision=p.revision AND p.revision=?3 AND p.position=?4",params![course_id.to_string(),reference.source_id,reference.revision,reference.position as i64],passage_from).optional().map_err(storage)?;
        out.push(passage.ok_or(
            "A selected passage is disabled, outdated, removed or belongs to another course.",
        )?);
    }
    Ok(out)
}

pub fn evidence(
    ws: &Workspace,
    course_id: CourseId,
    topic: &str,
    limit: usize,
) -> Result<Vec<Passage>> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    if limit == 0 {
        return Ok(vec![]);
    }
    let words = tokens(topic);
    if words.is_empty() {
        return Ok(vec![]);
    }
    let conn = db(ws)?;
    let mut stmt=conn.prepare("SELECT p.source_id,p.revision,p.position,p.title,p.kind,p.section,p.text FROM rede_source_fts JOIN rede_source_passages p ON p.source_id=rede_source_fts.source_id AND p.revision=rede_source_fts.revision AND p.position=rede_source_fts.position JOIN rede_sources s ON s.id=p.source_id WHERE rede_source_fts MATCH ?1 AND s.course_id=?2 AND s.enabled=1 AND s.removed=0 AND s.kind IN ('guide','material') AND s.revision=p.revision ORDER BY bm25(rede_source_fts,0,0,0,5,3,1) LIMIT 500").map_err(storage)?;
    stmt.query_map(
        params![fts_query(&words), course_id.to_string()],
        passage_from,
    )
    .map_err(storage)?
    .collect::<std::result::Result<Vec<_>, _>>()
    .map_err(storage).map(|items| items.into_iter().filter(|p| matches_topic(p, topic)).take(limit).collect())
}

pub fn rede_exam_coverage_impl(
    ws: &Workspace,
    course_id: CourseId,
    concept_id: ConceptId,
) -> Result<Coverage> {
    guard(ws, course_id)?;
    sync_guides(ws, course_id)?;
    let guides = study::indexed_guides(ws, course_id)?;
    let guide_id = format!("guide:{course_id}:{concept_id}");
    let guide = guides
        .iter()
        .find(|g| g.id == guide_id)
        .ok_or("Save a study guide for this topic first.")?;
    let topics = if guide.subtopics.is_empty() {
        vec![guide.title.clone()]
    } else {
        guide.subtopics.clone()
    };
    let mut results = Vec::new();
    for topic in topics {
        let found = evidence(ws, course_id, &topic, 100)?;
        let count = found.len();
        let source_count = found
            .iter()
            .map(|p| &p.source_id)
            .collect::<HashSet<_>>()
            .len();
        results.push(TopicCoverage {
            topic,
            passages: count,
            sources: source_count,
            missing: count == 0,
        });
    }
    let ready = results.iter().all(|t| !t.missing);
    Ok(Coverage {
        title: guide.title.clone(),
        topics: results,
        ready,
    })
}

#[tauri::command]
pub async fn rede_sources(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
) -> Result<Vec<Source>> {
    rede_sources_impl(&workspace, course_id)
}
#[tauri::command]
pub async fn rede_source_add(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    title: String,
    kind: String,
    text: String,
) -> Result<Source> {
    rede_source_add_impl(&workspace, course_id, title, kind, text)
}
#[tauri::command]
pub async fn rede_source_update(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    source_id: String,
    title: Option<String>,
    text: Option<String>,
    enabled: Option<bool>,
) -> Result<Source> {
    rede_source_update_impl(&workspace, course_id, source_id, title, text, enabled)
}
#[tauri::command]
pub async fn rede_source_remove(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    source_id: String,
) -> Result<()> {
    rede_source_remove_impl(&workspace, course_id, source_id)
}
#[tauri::command]
pub async fn rede_retrieve(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    query: String,
    topic: Option<String>,
    source_ids: Option<Vec<String>>,
) -> Result<Retrieval> {
    rede_retrieve_impl(&workspace, course_id, query, topic, source_ids)
}
#[tauri::command]
pub async fn rede_citation_open(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    source_id: String,
    revision: i64,
    position: usize,
) -> Result<Citation> {
    rede_citation_open_impl(&workspace, course_id, source_id, revision, position)
}
#[tauri::command]
pub async fn rede_exam_coverage(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
    concept_id: ConceptId,
) -> Result<Coverage> {
    rede_exam_coverage_impl(&workspace, course_id, concept_id)
}
