//! A narrow, read-only projection of graded desktop study evidence for the workspace.
//! Never return the study document, which includes questions, keys and student answers.
use super::{ConceptId, CourseId, MasteryState, OffsetDateTime, Outcome, StudyResult, Workspace};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConceptEvidence {
    id: ConceptId,
    title: String,
    mastery: MasteryState,
    prerequisites: Vec<String>,
    misconceptions: Vec<String>,
    transfer_correct: bool,
}

#[tauri::command]
pub async fn rede_depth_evidence(
    workspace: tauri::State<'_, Workspace>,
    course_id: CourseId,
) -> StudyResult<Vec<ConceptEvidence>> {
    summaries(&workspace, course_id)
}

fn summaries(workspace: &Workspace, course_id: CourseId) -> StudyResult<Vec<ConceptEvidence>> {
    // read() returns an empty Study for a missing record. Unlike change(), this
    // path never grades an expired exam or persists anything when opening a chat.
    let study = super::read(&workspace.connection()?, course_id, String::new())?;
    let now = OffsetDateTime::now_utc();
    Ok(study
        .concepts
        .iter()
        .map(|concept| {
            let (mastery, _, _) = study.concept_review(concept, now);
            let transfer_correct = study.evidence(concept.id).iter().any(|attempt| {
                attempt.is_transfer
                    && attempt.hints_used == 0
                    && attempt.outcome == Outcome::Correct
            });
            ConceptEvidence {
                id: concept.id,
                title: concept.title.clone(),
                mastery,
                // Desktop Study has no prerequisite edges or diagnosed misconception labels.
                prerequisites: vec![],
                misconceptions: vec![],
                transfer_correct,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::study::{self, Answer};
    use serde_json::{Value, json};

    #[test]
    fn absent_record_stays_absent() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("study.db")).unwrap();
        let db = workspace.connection().unwrap();
        study::init(&db).unwrap();
        assert!(summaries(&workspace, CourseId::new()).unwrap().is_empty());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM desktop_study", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn transfer_uses_only_independent_grade_evidence_and_exposes_no_answers() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("study.db")).unwrap();
        study::init(&workspace.connection().unwrap()).unwrap();
        for assisted in [true, false] {
            let course = workspace
                .create_course(if assisted { "Assisted" } else { "Solo" })
                .unwrap()
                .id;
            study::load_pilot_with_longer_diagnostic(&workspace, course, 0).unwrap();
            study::with_study(&workspace, course, |study, now| {
                study.start("interval-quiz".into(), now)?;
                Ok(true)
            })
            .unwrap();
            let saved =
                study::read(&workspace.connection().unwrap(), course, String::new()).unwrap();
            let id = saved.attempts.last().unwrap().id;
            if assisted {
                assert!(study::mark_assisted(&workspace, course, id).unwrap());
            }
            study::with_study(&workspace, course, |study, now| {
                let answer = Answer {
                    question_id: "q1".into(),
                    text: "The interval estimates the average, not individual wait times".into(),
                    images: vec![],
                };
                study.update(id, vec![answer], false, true, now)?;
                Ok(true)
            })
            .unwrap();
            let summaries = summaries(&workspace, course).unwrap();
            let view = study::change(&workspace, course, None).unwrap();
            let topic = &view["concepts"][0];
            assert_eq!(
                json!(summaries[0]),
                json!({
                    "id":topic["id"], "title": topic["title"], "mastery":topic["mastery"],
                    "prerequisites":[], "misconceptions":[], "transferCorrect": !assisted
                })
            );
            assert!(!summaries[1].transfer_correct);
        }
    }

    #[test]
    fn rede_materials_saves_leave_course_mastery_and_depth_evidence_unchanged() {
        use crate::rede_materials;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mastery.db");
        let workspace = Workspace::open(&path).unwrap();
        study::init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        study::load_pilot_with_longer_diagnostic(&workspace, course, 0).unwrap();
        study::with_study(&workspace, course, |saved, now| {
            saved.start("interval-quiz".into(), now)?;
            Ok(true)
        })
        .unwrap();
        let attempt = study::read(&workspace.connection().unwrap(), course, String::new())
            .unwrap().attempts.last().unwrap().id;
        study::with_study(&workspace, course, |saved, now| {
            saved.update(attempt, vec![Answer {
                question_id: "q1".into(),
                text: "The interval estimates the average, not individual wait times".into(),
                images: vec![],
            }], false, true, now)?;
            Ok(true)
        }).unwrap();

        let evidence_before = serde_json::to_vec(&summaries(&workspace, course).unwrap()).unwrap();
        let connection = workspace.connection().unwrap();
        let study_before: String = connection.query_row(
            "SELECT document FROM desktop_study WHERE course_id=?", [course.to_string()], |r| r.get(0)
        ).unwrap();
        rede_materials::init(&connection).unwrap();
        let assessments = |kind: &str, until: Value, done: bool| json!({
            "questions":[{"q":format!("{kind} prompt"),"a":"A","options":["A","B"]}],
            "responses":{"0":"A"},"index":0,"until":until,"done":done
        });
        let materials = json!({
            "notes":[{"title":"Intervals","body":"Study notes","versions":[]}],
            "cards":[["What is estimated?","A population mean"]],
            "Quiz":assessments("quiz", json!(null), true),
            "Exam":assessments("exam", json!(1876543210123_i64), true)
        });
        rede_materials::save(&connection, &course.to_string(), &materials).unwrap();
        drop(connection);

        let reopened = Workspace::open(&path).unwrap();
        let connection = reopened.connection().unwrap();
        let study_after: String = connection.query_row(
            "SELECT document FROM desktop_study WHERE course_id=?", [course.to_string()], |r| r.get(0)
        ).unwrap();
        let evidence_after = serde_json::to_vec(&summaries(&reopened, course).unwrap()).unwrap();
        assert_eq!(study_after.as_bytes(), study_before.as_bytes());
        assert_eq!(evidence_after, evidence_before);
    }
}
