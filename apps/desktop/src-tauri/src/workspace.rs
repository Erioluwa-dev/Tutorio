use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use contracts::{Course, CourseId, CourseRequest, EventBody, LearnerView, Level};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use store::Store;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseSummary {
    pub id: CourseId,
    pub title: String,
    pub updated_at: String,
    pub has_draft: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub content: String,
    pub updated_at: Option<String>,
}

/// Cloned to hand a background task (a diagnostic commentary) its own handle; it is only the database path.
#[derive(Clone)]
pub struct Workspace {
    database: PathBuf,
}

impl Workspace {
    pub fn open(database: &Path) -> Result<Self, String> {
        let workspace = Self {
            database: database.to_owned(),
        };
        workspace.learning_store()?;
        workspace
            .connection()?
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS desktop_drafts (
                course_id TEXT PRIMARY KEY,
                content TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );",
            )
            .map_err(storage_error)?;
        Ok(workspace)
    }

    pub fn list_courses(&self) -> Result<Vec<CourseSummary>, String> {
        let courses = self.learning_store()?.courses().map_err(storage_error)?;
        let drafts = self.connection()?;
        let mut statement = drafts
            .prepare("SELECT course_id, updated_at FROM desktop_drafts")
            .map_err(storage_error)?;
        let saved = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(storage_error)?
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(storage_error)?;

        let mut summaries = Vec::with_capacity(courses.len());
        for course in courses {
            let saved_at = saved.get(&course.id.to_string());
            let updated_at = match saved_at {
                Some(at) => OffsetDateTime::parse(at, &Rfc3339).map_err(storage_error)?,
                None => course.created_at,
            };
            summaries.push((
                updated_at,
                course_summary(&course, updated_at, saved_at.is_some())?,
            ));
        }
        summaries.sort_by(|left, right| right.0.cmp(&left.0).then(left.1.id.cmp(&right.1.id)));
        Ok(summaries.into_iter().map(|(_, summary)| summary).collect())
    }

    pub fn create_course(&self, title: &str) -> Result<CourseSummary, String> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 120 {
            return Err("Enter a course name between 1 and 120 characters.".into());
        }
        let now = OffsetDateTime::now_utc();
        let course = Course {
            id: CourseId::new(),
            request: CourseRequest {
                topic: title.to_owned(),
                goal: String::new(),
                level: Level::Beginner,
            },
            title: title.to_owned(),
            summary: String::new(),
            concepts: Vec::new(),
            created_at: now,
            author: "learner".into(),
        };
        let summary = course_summary(&course, now, false)?;
        self.learning_store()?
            .append(EventBody::CourseCreated {
                course: Box::new(course),
            })
            .map_err(storage_error)?;
        Ok(summary)
    }

    pub fn load_draft(&self, id: CourseId) -> Result<Draft, String> {
        self.require_course(id)?;
        let saved = self
            .connection()?
            .query_row(
                "SELECT content, updated_at FROM desktop_drafts WHERE course_id = ?1",
                [id.to_string()],
                |row| {
                    Ok(Draft {
                        content: row.get(0)?,
                        updated_at: Some(row.get(1)?),
                    })
                },
            )
            .optional()
            .map_err(storage_error)?;
        Ok(saved.unwrap_or(Draft {
            content: String::new(),
            updated_at: None,
        }))
    }

    pub fn save_draft(&self, id: CourseId, content: String) -> Result<Draft, String> {
        self.require_course(id)?;
        let updated_at = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .map_err(storage_error)?;
        self.connection()?
            .execute(
                "INSERT INTO desktop_drafts (course_id, content, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (course_id) DO UPDATE SET
                 content = excluded.content, updated_at = excluded.updated_at",
                params![id.to_string(), &content, &updated_at],
            )
            .map_err(storage_error)?;
        Ok(Draft {
            content,
            updated_at: Some(updated_at),
        })
    }

    pub fn course(&self, id: CourseId) -> Result<Course, String> {
        self.learning_store()?
            .course(id)
            .map_err(storage_error)?
            .ok_or_else(|| "This course could not be found.".into())
    }

    fn require_course(&self, id: CourseId) -> Result<(), String> {
        self.course(id).map(|_| ())
    }

    fn learning_store(&self) -> Result<Store, String> {
        Store::open(&self.database).map_err(storage_error)
    }

    pub fn connection(&self) -> Result<Connection, String> {
        let connection = Connection::open(&self.database).map_err(storage_error)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(storage_error)?;
        Ok(connection)
    }

    pub fn notes_dir(&self) -> Result<PathBuf, String> {
        let dir = self
            .database
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("notes");
        std::fs::create_dir_all(&dir).map_err(storage_error)?;
        Ok(dir)
    }

    pub fn attachments_dir(&self) -> Result<PathBuf, String> {
        let dir = self
            .database
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("attachments");
        std::fs::create_dir_all(&dir).map_err(storage_error)?;
        Ok(dir)
    }
}

fn course_summary(
    course: &Course,
    updated_at: OffsetDateTime,
    has_draft: bool,
) -> Result<CourseSummary, String> {
    Ok(CourseSummary {
        id: course.id,
        title: course.title.clone(),
        updated_at: updated_at.format(&Rfc3339).map_err(storage_error)?,
        has_draft,
    })
}

fn storage_error(error: impl std::fmt::Display) -> String {
    format!("Tutorio could not access the workspace. {error}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_course_and_latest_draft_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tutorio.db");
        let workspace = Workspace::open(&path).unwrap();
        assert!(workspace.list_courses().unwrap().is_empty());

        let course = workspace
            .create_course(" Introductory Statistics ")
            .unwrap();
        assert_eq!(course.title, "Introductory Statistics");
        assert!(!course.has_draft);
        assert!(
            workspace
                .load_draft(course.id)
                .unwrap()
                .updated_at
                .is_none()
        );

        workspace
            .save_draft(course.id, "First draft".into())
            .unwrap();
        workspace
            .save_draft(course.id, "Mean ≠ median.\nAdd an example.".into())
            .unwrap();
        drop(workspace);

        let reopened = Workspace::open(&path).unwrap();
        let courses = reopened.list_courses().unwrap();
        assert_eq!(courses.len(), 1);
        assert_eq!(courses[0].id, course.id);
        assert!(courses[0].has_draft);
        let draft = reopened.load_draft(course.id).unwrap();
        assert_eq!(draft.content, "Mean ≠ median.\nAdd an example.");
        assert!(draft.updated_at.is_some());
    }

    #[test]
    fn saves_an_empty_draft_only_for_its_own_course() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let first = workspace.create_course("Statistics").unwrap();
        let second = workspace.create_course("History").unwrap();

        let saved = workspace.save_draft(first.id, String::new()).unwrap();
        let untouched = workspace.load_draft(second.id).unwrap();
        assert!(saved.content.is_empty());
        assert!(saved.updated_at.is_some());
        assert!(untouched.updated_at.is_none());
        let courses = workspace.list_courses().unwrap();
        assert!(
            courses
                .iter()
                .find(|course| course.id == first.id)
                .unwrap()
                .has_draft
        );
        assert!(
            !courses
                .iter()
                .find(|course| course.id == second.id)
                .unwrap()
                .has_draft
        );
    }

    #[test]
    fn rejects_blank_titles_and_missing_courses() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();

        assert!(workspace.create_course("   ").is_err());
        assert!(workspace.create_course(&"x".repeat(121)).is_err());
        assert!(
            workspace
                .save_draft(CourseId::new(), "Draft".into())
                .is_err()
        );
        assert!(workspace.list_courses().unwrap().is_empty());
    }
}
