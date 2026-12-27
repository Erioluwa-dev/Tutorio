use super::*;
use std::collections::{HashMap, VecDeque};

// Same headings and fences as splitTopics() in rede-study.js. Keep raw slices,
// including the preamble and line endings, so joining them is lossless.
fn sections(body: &str) -> Vec<(&str, &str)> {
    let mut parts = Vec::new();
    let (mut heading, mut start, mut offset, mut fence) = ("", 0, 0, "");
    for line in body.split_inclusive('\n') {
        let marker = line.as_bytes()[0];
        let count = line.bytes().take_while(|b| *b == marker).count();
        if matches!(marker, b'`' | b'~') && count >= 3 {
            if fence.is_empty() {
                fence = &line[..count];
            } else if line.starts_with(fence) && line[count..].trim().is_empty() {
                fence = "";
            }
        } else if fence.is_empty()
            && marker == b'#'
            && count <= 4
            && line[count..].starts_with([' ', '\t'])
            && !line[count..].trim().is_empty()
        {
            if offset > start {
                parts.push((heading, &body[start..offset]));
            }
            heading = line[count..].trim();
            start = offset;
        }
        offset += line.len();
    }
    parts.push((heading, &body[start..]));
    parts
}

// Reserve matching titles before assigning positional fallbacks to renames.
// Occurrence order disambiguates repeated headings in legacy ID-less JSON.
fn identities(old: &[(i64, String)], new: &[&str]) -> Vec<Option<i64>> {
    let mut by_title: HashMap<&str, VecDeque<i64>> = HashMap::new();
    for (id, title) in old {
        by_title.entry(title).or_default().push_back(*id);
    }
    let mut ids: Vec<_> = new
        .iter()
        .map(|title| by_title.get_mut(title)?.pop_front())
        .collect();
    let reserved: HashSet<_> = ids.iter().flatten().copied().collect();
    for (slot, (id, _)) in ids.iter_mut().zip(old) {
        if slot.is_none() && !reserved.contains(id) {
            *slot = Some(*id);
        }
    }
    ids
}

// Match sections by the passage they contain before falling back to headings
// or positions. Repeated exact sections retain occurrence order; a body is a
// rename key only when it is non-empty and unique on both unmatched sides.
fn section_body<'a>(heading: &str, markdown: &'a str) -> &'a str {
    // Moving the last section adds a line break, so ignore surrounding space.
    if heading.is_empty() {
        markdown.trim()
    } else {
        markdown
            .split_inclusive('\n')
            .next()
            .map_or("", |line| markdown[line.len()..].trim())
    }
}

fn section_identities(
    old: &[(i64, String, String)],
    new: &[(&str, &str)],
) -> Vec<Option<i64>> {
    let mut ids = vec![None; new.len()];
    let mut used_old = vec![false; old.len()];

    let mut exact: HashMap<(&str, &str), VecDeque<usize>> = HashMap::new();
    for (index, (_, heading, markdown)) in old.iter().enumerate() {
        exact
            .entry((heading.as_str(), markdown.trim_end()))
            .or_default()
            .push_back(index);
    }
    for (index, (heading, markdown)) in new.iter().enumerate() {
        if let Some(old_index) = exact
            .get_mut(&(*heading, markdown.trim_end()))
            .and_then(VecDeque::pop_front)
        {
            ids[index] = Some(old[old_index].0);
            used_old[old_index] = true;
        }
    }

    for (new_index, (heading, markdown)) in new.iter().enumerate() {
        let body = section_body(heading, markdown);
        if ids[new_index].is_some() || body.is_empty() {
            continue;
        }
        let old_matches: Vec<_> = old
            .iter()
            .enumerate()
            .filter(|(index, (_, old_heading, old_markdown))| {
                !used_old[*index] && section_body(old_heading, old_markdown) == body
            })
            .map(|(index, _)| index)
            .collect();
        let new_matches = new
            .iter()
            .enumerate()
            .filter(|(index, (heading, markdown))| {
                ids[*index].is_none() && section_body(heading, markdown) == body
            })
            .count();
        if old_matches.len() == 1 && new_matches == 1 {
            let old_index = old_matches[0];
            ids[new_index] = Some(old[old_index].0);
            used_old[old_index] = true;
        }
    }

    let mut by_heading: HashMap<&str, VecDeque<usize>> = HashMap::new();
    for (index, (_, heading, _)) in old.iter().enumerate() {
        if !used_old[index] {
            by_heading.entry(heading).or_default().push_back(index);
        }
    }
    for (index, (heading, _)) in new.iter().enumerate() {
        if ids[index].is_none() {
            if let Some(old_index) = by_heading.get_mut(heading).and_then(VecDeque::pop_front) {
                ids[index] = Some(old[old_index].0);
                used_old[old_index] = true;
            }
        }
    }

    let remaining_old = old
        .iter()
        .enumerate()
        .filter(|(index, _)| !used_old[*index])
        .map(|(_, (id, _, _))| *id);
    let remaining_new = ids.iter_mut().filter(|slot| slot.is_none());
    for (slot, id) in remaining_new.zip(remaining_old) {
        *slot = Some(id);
    }
    ids
}

fn reconcile(conn: &Connection, document: i64, body: &str) -> DbResult<()> {
    let parts = sections(body);
    let mut stmt = conn.prepare_cached(
        "SELECT section_id,heading,markdown FROM rede_study_sections WHERE document_id=? ORDER BY ordinal",
    )?;
    let old = stmt
        .query_map([document], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    let ids = section_identities(
        &old,
        &parts.iter().map(|(heading, markdown)| (*heading, *markdown)).collect::<Vec<_>>(),
    );
    // Park only moved/removed rows below zero to avoid unique position conflicts.
    for (i, (id, _, _)) in old.iter().enumerate() {
        if ids.get(i) != Some(&Some(*id)) {
            conn.execute(
                "UPDATE rede_study_sections SET ordinal=-1-ordinal WHERE section_id=?",
                [id],
            )?;
        }
    }
    for (i, (heading, markdown)) in parts.iter().enumerate() {
        conn.prepare_cached("INSERT INTO rede_study_sections(section_id,document_id,ordinal,heading,markdown) VALUES(?,?,?,?,?)
            ON CONFLICT(section_id) DO UPDATE SET ordinal=excluded.ordinal,heading=excluded.heading,markdown=excluded.markdown
            WHERE ordinal!=excluded.ordinal OR heading!=excluded.heading OR markdown!=excluded.markdown")?
            .execute(params![ids[i],document,i as i64,heading,markdown])?;
    }
    conn.execute(
        "DELETE FROM rede_study_sections WHERE document_id=? AND ordinal<0",
        [document],
    )?;
    Ok(())
}

pub(super) fn sync(conn: &Connection, id: &str, notes: &[Note]) -> DbResult<()> {
    let mut stmt = conn.prepare_cached(
        "SELECT document_id,title FROM rede_study_documents WHERE thread_id=? ORDER BY ordinal",
    )?;
    let old = stmt
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    let ids = identities(
        &old,
        &notes.iter().map(|n| n.title.as_str()).collect::<Vec<_>>(),
    );
    for (i, (doc, _)) in old.iter().enumerate() {
        if ids.get(i) != Some(&Some(*doc)) {
            conn.execute(
                "UPDATE rede_study_documents SET ordinal=-1-ordinal WHERE document_id=?",
                [doc],
            )?;
        }
    }
    for (i, n) in notes.iter().enumerate() {
        conn.prepare_cached("INSERT INTO rede_study_documents(document_id,thread_id,ordinal,title,extra) VALUES(?,?,?,?,?)
            ON CONFLICT(document_id) DO UPDATE SET ordinal=excluded.ordinal,title=excluded.title,extra=excluded.extra
            WHERE ordinal!=excluded.ordinal OR title!=excluded.title OR extra!=excluded.extra")?
            .execute(params![ids[i],id,i as i64,n.title,serde_json::to_string(&n.extra)?])?;
        let document = ids[i].unwrap_or_else(|| conn.last_insert_rowid());
        reconcile(conn, document, &n.body)?;
        conn.execute(
            "DELETE FROM rede_study_versions WHERE document_id=? AND ordinal>=?",
            params![document, n.versions.len() as i64],
        )?;
        for (j, v) in n.versions.iter().enumerate() {
            conn.prepare_cached("INSERT INTO rede_study_versions VALUES(?,?,?,?,?,?)
                ON CONFLICT(document_id,ordinal) DO UPDATE SET title=excluded.title,markdown=excluded.markdown,saved_at=excluded.saved_at,extra=excluded.extra
                WHERE title!=excluded.title OR markdown!=excluded.markdown OR saved_at!=excluded.saved_at OR extra!=excluded.extra")?
                .execute(params![document,j as i64,v.title,v.body,v.date,serde_json::to_string(&v.extra)?])?;
        }
    }
    for (doc, _) in old {
        if !ids.contains(&Some(doc)) {
            conn.execute("DELETE FROM rede_study_versions WHERE document_id=?", [doc])?;
            conn.execute("DELETE FROM rede_study_sections WHERE document_id=?", [doc])?;
            conn.execute(
                "DELETE FROM rede_study_documents WHERE document_id=?",
                [doc],
            )?;
        }
    }
    Ok(())
}

pub(super) fn load(conn: &Connection, id: &str) -> DbResult<Value> {
    let mut notes = Vec::new();
    let mut stmt=conn.prepare_cached("SELECT document_id,title,extra FROM rede_study_documents WHERE thread_id=? ORDER BY ordinal")?;
    let mut docs = stmt.query([id])?;
    while let Some(r) = docs.next()? {
        let doc: i64 = r.get(0)?;
        let mut parts = conn.prepare_cached(
            "SELECT markdown FROM rede_study_sections WHERE document_id=? ORDER BY ordinal",
        )?;
        let body = parts
            .query_map([doc], |r| r.get::<_, String>(0))?
            .collect::<Result<String, _>>()?;
        let mut versions = Vec::new();
        let mut stmt=conn.prepare_cached("SELECT title,markdown,saved_at,extra FROM rede_study_versions WHERE document_id=? ORDER BY ordinal")?;
        let mut rows = stmt.query([doc])?;
        while let Some(v) = rows.next()? {
            versions.push(merge(v.get(3)?,json!({"title":v.get::<_,String>(0)?,"body":v.get::<_,String>(1)?,"date":v.get::<_,i64>(2)?}))?);
        }
        notes.push(merge(
            r.get(2)?,
            json!({"title":r.get::<_,String>(1)?,"body":body,"versions":versions}),
        )?);
    }
    Ok(Value::Array(notes))
}
