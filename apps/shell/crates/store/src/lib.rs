//! Local persistence for Tutorio Shell: an append-only SQLite event log with a derived
//! projection held in memory and rebuilt from the log on open (D-38).
//!
//! The log is the only thing written. Derived state (courses, lessons, attempts, mastery) is a
//! pure function of it, so there is nothing to migrate or repair: a bug in a rule is fixed by
//! reopening the database. Learner counts are small, so rebuilding on open is cheap.

mod projection;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use contracts::{
    Attempt, ConceptId, ContractError, Course, CourseId, Event, EventBody, EventId, Exam, ExamId,
    Exercise, ExerciseId, LearnerState, LearnerView, Lesson, NextAction, Submission,
};
use rusqlite::{Connection, params};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::projection::Projection;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("could not create data directory {0}: {1}")]
    Dir(PathBuf, std::io::Error),
    #[error("event {id} in the log is unreadable: {reason}")]
    CorruptEvent { id: String, reason: String },
    #[error("could not encode event: {0}")]
    Encode(#[from] serde_json::Error),
    #[error("could not format timestamp: {0}")]
    Time(#[from] time::error::Format),
}

impl From<StoreError> for ContractError {
    fn from(e: StoreError) -> Self {
        ContractError::Io(e.to_string())
    }
}

/// `$XDG_DATA_HOME/tutorio-shell` (platform data dir elsewhere). `None` when the platform has no
/// data directory.
pub fn default_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("tutorio-shell"))
}

/// The event log plus its in-memory projection. All access goes through one mutex, so it is safe
/// to share an `Arc<Store>` between the tool server's tasks and the shell.
pub struct Store {
    inner: Mutex<Inner>,
}

struct Inner {
    conn: Connection,
    projection: Projection,
}

impl Store {
    /// Opens (creating if needed) the database at `path` and rebuilds state from its log.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let path = path.as_ref();
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir).map_err(|e| StoreError::Dir(dir.to_path_buf(), e))?;
        }
        Self::from_connection(Connection::open(path)?)
    }

    /// A throwaway in-memory store, for tests of code that sits on top of the store.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    fn from_connection(conn: Connection) -> Result<Self, StoreError> {
        // WAL keeps a crash from corrupting the log; NORMAL sync is safe with WAL.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS events (
                seq  INTEGER PRIMARY KEY AUTOINCREMENT,
                id   TEXT NOT NULL UNIQUE,
                at   TEXT NOT NULL,
                body TEXT NOT NULL
            );",
        )?;
        let mut projection = Projection::default();
        for event in read_events(&conn)? {
            projection.apply(&event.body);
        }
        Ok(Self {
            inner: Mutex::new(Inner { conn, projection }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while holding the lock cannot leave the log half-written (inserts are single
        // statements), and the projection is only mutated after a successful insert, so
        // continuing with the inner value is sound.
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Appends an event to the log and applies it to the projection. Nothing is applied unless
    /// the insert succeeded, so memory never runs ahead of disk.
    pub fn append(&self, body: EventBody) -> Result<Event, StoreError> {
        let event = Event {
            id: EventId(Uuid::new_v4()),
            at: OffsetDateTime::now_utc(),
            body,
        };
        let json = serde_json::to_string(&event.body)?;
        let at = event.at.format(&Rfc3339)?;
        let mut inner = self.lock();
        inner.conn.execute(
            "INSERT INTO events (id, at, body) VALUES (?1, ?2, ?3)",
            params![event.id.to_string(), at, json],
        )?;
        inner.projection.apply(&event.body);
        Ok(event)
    }

    /// Every event, oldest first (re-read from disk).
    pub fn events(&self) -> Result<Vec<Event>, StoreError> {
        read_events(&self.lock().conn)
    }

    pub fn exercise(&self, id: ExerciseId) -> Option<Exercise> {
        self.lock().projection.exercise(id).cloned()
    }

    pub fn exam(&self, id: ExamId) -> Option<Exam> {
        self.lock().projection.exam(id).cloned()
    }

    /// The ungraded submission for a target, if any (it survives restarts: it is in the log).
    pub fn pending_submission(&self, target: &contracts::AttemptTarget) -> Option<Submission> {
        self.lock().projection.pending_submission(target).cloned()
    }

    /// Every ungraded submission, oldest first.
    pub fn pending_submissions(&self) -> Vec<Submission> {
        self.lock().projection.pending_submissions()
    }

    /// Highest hint level shown for the exercise so far (0 when none).
    pub fn hints_shown(&self, id: ExerciseId) -> u8 {
        self.lock().projection.hints_shown(id)
    }

    pub fn course_of_concept(&self, concept: ConceptId) -> Option<CourseId> {
        self.lock().projection.course_of_concept(concept)
    }

    /// Misconceptions recorded for the concept and not yet resolved.
    pub fn open_misconceptions(&self, concept: ConceptId) -> Vec<String> {
        self.lock().projection.open_misconceptions(concept)
    }

    /// `learner_state` with an explicit clock, so reviews due and evidence text are testable.
    pub fn learner_state_at(
        &self,
        id: CourseId,
        now: OffsetDateTime,
    ) -> Result<LearnerState, ContractError> {
        self.lock().projection.learner_state(id, now)
    }

    /// `next_action` with an explicit clock.
    pub fn next_action_at(
        &self,
        id: CourseId,
        now: OffsetDateTime,
    ) -> Result<NextAction, ContractError> {
        self.lock().projection.next_action(id, now)
    }
}

fn read_events(conn: &Connection) -> Result<Vec<Event>, StoreError> {
    let mut stmt = conn.prepare("SELECT id, at, body FROM events ORDER BY seq")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut events = Vec::new();
    for row in rows {
        let (id, at, body) = row?;
        let corrupt = |reason: String| StoreError::CorruptEvent {
            id: id.clone(),
            reason,
        };
        let uuid = Uuid::parse_str(&id).map_err(|e| corrupt(e.to_string()))?;
        let at = OffsetDateTime::parse(&at, &Rfc3339).map_err(|e| corrupt(e.to_string()))?;
        let body: EventBody = serde_json::from_str(&body).map_err(|e| corrupt(e.to_string()))?;
        events.push(Event {
            id: EventId(uuid),
            at,
            body,
        });
    }
    Ok(events)
}

impl LearnerView for Store {
    fn courses(&self) -> Result<Vec<Course>, ContractError> {
        Ok(self.lock().projection.courses())
    }

    fn course(&self, id: CourseId) -> Result<Option<Course>, ContractError> {
        Ok(self.lock().projection.course(id).cloned())
    }

    fn learner_state(&self, id: CourseId) -> Result<LearnerState, ContractError> {
        self.learner_state_at(id, OffsetDateTime::now_utc())
    }

    fn next_action(&self, id: CourseId) -> Result<NextAction, ContractError> {
        self.next_action_at(id, OffsetDateTime::now_utc())
    }

    fn lessons(&self, concept: ConceptId) -> Result<Vec<Lesson>, ContractError> {
        Ok(self.lock().projection.lessons(concept))
    }

    fn exercises(&self, concept: ConceptId) -> Result<Vec<Exercise>, ContractError> {
        Ok(self.lock().projection.exercises(concept))
    }

    fn exams(&self, course: CourseId) -> Result<Vec<Exam>, ContractError> {
        Ok(self.lock().projection.exams(course))
    }

    fn attempts(&self, concept: ConceptId) -> Result<Vec<Attempt>, ContractError> {
        Ok(self.lock().projection.attempts(concept))
    }
}

#[cfg(test)]
mod tests;
