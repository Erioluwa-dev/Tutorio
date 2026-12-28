//! SQLite backing for the Rede study panel. The caller owns the transaction.
//! Preserve extension fields at their original level; do not shadow normalized
//! rows with a second, potentially divergent copy of the complete JSON.
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};

mod documents;
#[cfg(test)]
mod tests;

type Extra = Map<String, Value>;
type DbResult<T> = Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Study {
    active: Option<usize>,
    pos: Option<usize>,
    notes: Option<Vec<Note>>,
    draft: Option<Draft>,
    cards: Option<Vec<(String, String)>>,
    learned: Option<Vec<usize>>,
    chats: Option<BTreeMap<String, Vec<Message>>>,
    #[serde(rename = "Exam")]
    exam: Option<Attempt>,
    #[serde(rename = "Quiz")]
    quiz: Option<Attempt>,
    #[serde(flatten)]
    extra: Extra,
}

#[derive(Deserialize)]
struct Note {
    title: String,
    body: String,
    versions: Vec<Version>,
    #[serde(flatten)]
    extra: Extra,
}
#[derive(Deserialize)]
struct Version {
    title: String,
    body: String,
    date: i64,
    #[serde(flatten)]
    extra: Extra,
}
#[derive(Deserialize)]
struct Draft {
    title: String,
    body: String,
    #[serde(flatten)]
    extra: Extra,
}
#[derive(Deserialize)]
struct Message {
    role: String,
    text: String,
    #[serde(flatten)]
    extra: Extra,
}
#[derive(Deserialize)]
struct Attempt {
    questions: Vec<Question>,
    responses: BTreeMap<String, String>,
    index: usize,
    until: Value,
    done: bool,
    #[serde(flatten)]
    extra: Extra,
}
#[derive(Deserialize)]
struct Question {
    q: String,
    a: String,
    options: Vec<String>,
    #[serde(flatten)]
    extra: Extra,
}

pub fn init(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("rede_materials/schema.sql"))
        .map_err(|e| e.to_string())
}

fn validate(value: &Value) -> DbResult<Study> {
    let study: Study = serde_json::from_value(value.clone())?;
    for field in [
        "active", "pos", "notes", "draft", "cards", "learned", "chats", "Quiz", "Exam",
    ] {
        if value.get(field).is_some_and(Value::is_null) {
            return Err(format!("Study field {field} cannot be null").into());
        }
    }
    let count = study.cards.as_ref().map_or(0, Vec::len);
    let mut seen = HashSet::new();
    if study.active.unwrap_or(0) >= study.notes.as_ref().map_or(0, Vec::len).max(1)
        || study.pos.unwrap_or(0) >= count.max(1)
        || study
            .learned
            .iter()
            .flatten()
            .any(|&p| p >= count || !seen.insert(p))
    {
        return Err("Invalid study position or card progress".into());
    }
    for test in [&study.quiz, &study.exam].into_iter().flatten() {
        if test.index >= test.questions.len() || !(test.until.is_null() || test.until.is_i64()) {
            return Err("Invalid assessment position or deadline".into());
        }
        for (key, response) in &test.responses {
            let i: usize = key.parse()?;
            if i.to_string() != *key
                || !test
                    .questions
                    .get(i)
                    .is_some_and(|q| q.options.contains(response))
            {
                return Err("Invalid assessment response".into());
            }
        }
    }
    Ok(study)
}

pub fn save(conn: &Connection, id: &str, value: &Value) -> Result<(), String> {
    let write = || -> DbResult<()> {
        let data = validate(value)?;
        conn.execute(
            "INSERT INTO rede_study_threads VALUES(?,?,?,?,?,?,?,?)
            ON CONFLICT(thread_id) DO UPDATE SET active_note=excluded.active_note,
            card_position=excluded.card_position,has_notes=excluded.has_notes,
            has_cards=excluded.has_cards,has_learned=excluded.has_learned,
            has_chats=excluded.has_chats,extra=excluded.extra",
            params![
                id,
                data.active.map(|x| x as i64),
                data.pos.map(|x| x as i64),
                data.notes.is_some(),
                data.cards.is_some(),
                data.learned.is_some(),
                data.chats.is_some(),
                serde_json::to_string(&data.extra)?
            ],
        )?;
        documents::sync(conn, id, data.notes.as_deref().unwrap_or_default())?;
        if let Some(d) = data.draft {
            conn.execute(
                "INSERT INTO rede_study_drafts VALUES(?,?,?,?) ON CONFLICT(thread_id)
                DO UPDATE SET title=excluded.title,markdown=excluded.markdown,extra=excluded.extra",
                params![id, d.title, d.body, serde_json::to_string(&d.extra)?],
            )?;
        } else {
            conn.execute("DELETE FROM rede_study_drafts WHERE thread_id=?", [id])?;
        }
        let cards = data.cards.unwrap_or_default();
        let mut learned = vec![None; cards.len()];
        for (order, index) in data.learned.unwrap_or_default().into_iter().enumerate() {
            learned[index] = Some(order as i64);
        }
        conn.execute(
            "DELETE FROM rede_study_cards WHERE thread_id=? AND ordinal>=?",
            params![id, cards.len() as i64],
        )?;
        for (i, (q, a)) in cards.iter().enumerate() {
            conn.prepare_cached("INSERT INTO rede_study_cards VALUES(?,?,?,?,?)
                ON CONFLICT(thread_id,ordinal) DO UPDATE SET front=excluded.front,back=excluded.back,
                learned_order=excluded.learned_order WHERE front IS NOT excluded.front
                OR back IS NOT excluded.back OR learned_order IS NOT excluded.learned_order")?
                .execute(params![id,i as i64,q,a,learned[i]])?;
        }
        let chats = data.chats.unwrap_or_default();
        let mut scopes = conn.prepare("SELECT scope FROM rede_study_chats WHERE thread_id=?")?;
        let existing = scopes
            .query_map([id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        for k in existing {
            if !chats.contains_key(&k) {
                conn.execute(
                    "DELETE FROM rede_study_messages WHERE thread_id=? AND scope=?",
                    [id, &k],
                )?;
                conn.execute(
                    "DELETE FROM rede_study_chats WHERE thread_id=? AND scope=?",
                    [id, &k],
                )?;
            }
        }
        for (scope, log) in chats {
            conn.execute(
                "INSERT OR IGNORE INTO rede_study_chats VALUES(?,?)",
                [id, &scope],
            )?;
            conn.execute(
                "DELETE FROM rede_study_messages WHERE thread_id=? AND scope=? AND ordinal>=?",
                params![id, scope, log.len() as i64],
            )?;
            for (i, m) in log.iter().enumerate() {
                conn.prepare_cached("INSERT INTO rede_study_messages VALUES(?,?,?,?,?,?)
                    ON CONFLICT(thread_id,scope,ordinal) DO UPDATE SET role=excluded.role,
                    message=excluded.message,extra=excluded.extra
                    WHERE role!=excluded.role OR message!=excluded.message OR extra!=excluded.extra")?
                    .execute(params![id,scope,i as i64,m.role,m.text,serde_json::to_string(&m.extra)?])?;
            }
        }
        for (kind, test) in [("Quiz", data.quiz), ("Exam", data.exam)] {
            let Some(t) = test else {
                conn.execute(
                    "DELETE FROM rede_study_questions WHERE thread_id=? AND kind=?",
                    [id, kind],
                )?;
                conn.execute(
                    "DELETE FROM rede_study_attempts WHERE thread_id=? AND kind=?",
                    [id, kind],
                )?;
                continue;
            };
            conn.execute("INSERT INTO rede_study_attempts VALUES(?,?,?,?,?,?)
                ON CONFLICT(thread_id,kind) DO UPDATE SET current_question=excluded.current_question,
                deadline=excluded.deadline,submitted=excluded.submitted,extra=excluded.extra",
                params![id,kind,t.index as i64,t.until.as_i64(),t.done,serde_json::to_string(&t.extra)?])?;
            conn.execute(
                "DELETE FROM rede_study_questions WHERE thread_id=? AND kind=? AND ordinal>=?",
                params![id, kind, t.questions.len() as i64],
            )?;
            for (i, q) in t.questions.iter().enumerate() {
                conn.prepare_cached("INSERT INTO rede_study_questions VALUES(?,?,?,?,?,?,?,?)
                    ON CONFLICT(thread_id,kind,ordinal) DO UPDATE SET prompt=excluded.prompt,
                    answer=excluded.answer,options=excluded.options,response=excluded.response,extra=excluded.extra
                    WHERE prompt!=excluded.prompt OR answer!=excluded.answer OR options!=excluded.options
                    OR response IS NOT excluded.response OR extra!=excluded.extra")?
                    .execute(params![id,kind,i as i64,q.q,q.a,serde_json::to_string(&q.options)?,
                        t.responses.get(&i.to_string()),serde_json::to_string(&q.extra)?])?;
            }
        }
        Ok(())
    };
    write().map_err(|e| format!("Cannot save study {id}: {e}"))
}

// Only merge extension fields into an object assembled from typed columns.
fn merge(extra: String, mut fields: Value) -> DbResult<Value> {
    let mut result: Extra = serde_json::from_str(&extra)?;
    result.append(fields.as_object_mut().expect("fixed object"));
    Ok(Value::Object(result))
}
pub fn load(conn: &Connection) -> Result<Value, String> {
    let read = || -> DbResult<Value> {
        let mut result = Extra::new();
        let mut statement = conn.prepare("SELECT thread_id,active_note,card_position,has_notes,has_cards,has_learned,has_chats,extra FROM rede_study_threads")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let mut item: Value = serde_json::from_str(&row.get::<_, String>(7)?)?;
            if !item.is_object() {
                return Err("Invalid study metadata".into());
            }
            for (i, key) in [(1, "active"), (2, "pos")] {
                if let Some(position) = row.get::<_, Option<i64>>(i)? {
                    item[key] = json!(position);
                }
            }
            if row.get::<_, bool>(3)? {
                item["notes"] = documents::load(conn, &id)?;
            }
            let mut drafts = conn.prepare_cached(
                "SELECT title,markdown,extra FROM rede_study_drafts WHERE thread_id=?",
            )?;
            if let Some(r) = drafts.query([&id])?.next()? {
                item["draft"] = merge(
                    r.get(2)?,
                    json!({"title":r.get::<_,String>(0)?,"body":r.get::<_,String>(1)?}),
                )?;
            }
            if row.get::<_, bool>(4)? {
                let mut cards = conn.prepare_cached(
                    "SELECT front,back FROM rede_study_cards WHERE thread_id=? ORDER BY ordinal",
                )?;
                item["cards"] = Value::Array(
                    cards
                        .query_map([&id], |r| {
                            Ok(json!([r.get::<_, String>(0)?, r.get::<_, String>(1)?]))
                        })?
                        .collect::<Result<_, _>>()?,
                );
            }
            if row.get::<_, bool>(5)? {
                let mut learned=conn.prepare_cached("SELECT ordinal FROM rede_study_cards WHERE thread_id=? AND learned_order IS NOT NULL ORDER BY learned_order")?;
                item["learned"] = Value::Array(
                    learned
                        .query_map([&id], |r| Ok(json!(r.get::<_, i64>(0)?)))?
                        .collect::<Result<_, _>>()?,
                );
            }
            if row.get::<_, bool>(6)? {
                let mut chats = Extra::new();
                let mut scopes =
                    conn.prepare_cached("SELECT scope FROM rede_study_chats WHERE thread_id=?")?;
                for scope in scopes.query_map([&id], |r| r.get::<_, String>(0))? {
                    let scope = scope?;
                    let mut messages = vec![];
                    let mut logs=conn.prepare_cached("SELECT role,message,extra FROM rede_study_messages WHERE thread_id=? AND scope=? ORDER BY ordinal")?;
                    let mut log = logs.query([&id, &scope])?;
                    while let Some(r) = log.next()? {
                        messages.push(merge(
                            r.get(2)?,
                            json!({"role":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?}),
                        )?);
                    }
                    chats.insert(scope, Value::Array(messages));
                }
                item["chats"] = Value::Object(chats);
            }
            let mut attempts=conn.prepare_cached("SELECT kind,current_question,deadline,submitted,extra FROM rede_study_attempts WHERE thread_id=?")?;
            let mut tests = attempts.query([&id])?;
            while let Some(r) = tests.next()? {
                let kind: String = r.get(0)?;
                let mut questions = vec![];
                let mut responses = Extra::new();
                let mut qs=conn.prepare_cached("SELECT prompt,answer,options,response,extra FROM rede_study_questions WHERE thread_id=? AND kind=? ORDER BY ordinal")?;
                let mut items = qs.query([&id, &kind])?;
                while let Some(q) = items.next()? {
                    if let Some(response) = q.get::<_, Option<String>>(3)? {
                        responses.insert(questions.len().to_string(), Value::String(response));
                    }
                    let options: Vec<String> = serde_json::from_str(&q.get::<_, String>(2)?)?;
                    questions.push(merge(q.get(4)?,json!({"q":q.get::<_,String>(0)?,"a":q.get::<_,String>(1)?,"options":options}))?);
                }
                item[kind] = merge(
                    r.get(4)?,
                    json!({"index":r.get::<_,i64>(1)?,"until":r.get::<_,Option<i64>>(2)?,"done":r.get::<_,bool>(3)?,"questions":questions,"responses":responses}),
                )?;
            }
            result.insert(id, item);
        }
        Ok(Value::Object(result))
    };
    read().map_err(|e| format!("Cannot load studies: {e}"))
}
