//! A study pack: notes, a short quiz and flashcards for one study topic, made as one run.
//!
//! Each part is the same verified lead run it is on its own; the pack only orders them, skips parts the topic
//! already has, and stops at the first failure. Parts saved before a failure stay saved.

use crate::run_events;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    Notes,
    Quiz,
    Flashcards,
}

impl Part {
    pub const ALL: [Part; 3] = [Part::Notes, Part::Quiz, Part::Flashcards];

    pub fn label(self) -> &'static str {
        match self {
            Part::Notes => "study guide",
            Part::Quiz => "practice quiz",
            Part::Flashcards => "flashcards",
        }
    }

    fn stage(self) -> &'static str {
        match self {
            Part::Notes => "Study pack: notes",
            Part::Quiz => "Study pack: quiz",
            Part::Flashcards => "Study pack: flashcards",
        }
    }
}

/// What the topic already has when the pack starts.
#[derive(Clone, Copy, Debug, Default)]
pub struct Existing {
    pub guide: bool,
    pub quiz: bool,
    pub flashcards: bool,
}

impl Existing {
    fn has(self, part: Part) -> bool {
        match part {
            Part::Notes => self.guide,
            Part::Quiz => self.quiz,
            Part::Flashcards => self.flashcards,
        }
    }
}

/// The work behind each part. The real one runs the lead (and checker); tests stub it.
pub trait Steps {
    fn run(&mut self, part: Part) -> impl std::future::Future<Output = Result<(), String>>;
}

/// Runs the parts in order under one parent step "Study pack: <topic>", each part as a child step. A part the
/// topic already has shows as a finished child and is not run again. Returns the parts that were made.
pub async fn run(topic: &str, existing: Existing, steps: &mut impl Steps) -> Result<Vec<Part>, String> {
    run_events::within(&format!("Study pack: {topic}"), async {
        let mut made = Vec::new();
        for part in Part::ALL {
            if existing.has(part) {
                run_events::within::<_, String>(&format!("{} (already saved)", part.stage()), async { Ok(()) })
                    .await?;
                continue;
            }
            run_events::within(part.stage(), steps.run(part)).await.map_err(|error| {
                let kept = if made.is_empty() {
                    String::new()
                } else {
                    let names: Vec<_> = made.iter().map(|part: &Part| part.label()).collect();
                    format!(" The {} {} saved.", names.join(" and "), if made.len() == 1 { "is" } else { "are" })
                };
                format!("The study pack stopped at the {}: {error}{kept}", part.label())
            })?;
            made.push(part);
        }
        Ok(made)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_events::RunEventState;

    #[derive(Default)]
    struct Stub {
        fail_at: Option<Part>,
        calls: Vec<Part>,
    }

    impl Steps for Stub {
        async fn run(&mut self, part: Part) -> Result<(), String> {
            self.calls.push(part);
            if self.fail_at == Some(part) { Err("the checker disagreed".into()) } else { Ok(()) }
        }
    }

    fn block_on<T>(work: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(work)
    }

    #[test]
    fn runs_notes_then_quiz_then_flashcards() {
        let mut stub = Stub::default();
        let made = block_on(run("Limits", Existing::default(), &mut stub)).unwrap();
        assert_eq!(made, Part::ALL);
        assert_eq!(stub.calls, Part::ALL);
    }

    #[test]
    fn skips_the_notes_when_the_topic_already_has_a_guide() {
        let mut stub = Stub::default();
        let existing = Existing { guide: true, ..Existing::default() };
        let made = block_on(run("Limits", existing, &mut stub)).unwrap();
        assert_eq!(made, [Part::Quiz, Part::Flashcards]);
        assert_eq!(stub.calls, [Part::Quiz, Part::Flashcards]);
    }

    #[test]
    fn a_failure_stops_the_pack_and_names_the_part() {
        let mut stub = Stub { fail_at: Some(Part::Quiz), ..Stub::default() };
        let error = block_on(run("Limits", Existing::default(), &mut stub)).unwrap_err();
        assert_eq!(stub.calls, [Part::Notes, Part::Quiz], "flashcards never start");
        assert!(error.contains("stopped at the practice quiz"), "{error}");
        assert!(error.contains("the checker disagreed"), "{error}");
        assert!(error.contains("The study guide is saved."), "{error}");
    }

    #[test]
    fn the_pack_is_one_parent_step_with_each_part_as_a_child() {
        run_events::take_captured();
        let existing = Existing { guide: true, ..Existing::default() };
        let mut stub = Stub { fail_at: Some(Part::Flashcards), ..Stub::default() };
        let _ = block_on(run("Limits", existing, &mut stub));
        let events = run_events::take_captured();
        let pack = events.iter().find(|event| event.stage == "Study pack: Limits").unwrap();
        assert_eq!(pack.parent_id, None, "the pack is the run");
        let children: Vec<_> = events.iter()
            .filter(|event| event.parent_id.as_deref() == Some(pack.run_id.as_str()))
            .filter(|event| event.state != RunEventState::Running)
            .map(|event| (event.stage.as_str(), event.state))
            .collect();
        assert_eq!(children, [
            ("Study pack: notes (already saved)", RunEventState::Succeeded),
            ("Study pack: quiz", RunEventState::Succeeded),
            ("Study pack: flashcards", RunEventState::Failed),
        ]);
        assert_eq!(events.last().unwrap().run_id, pack.run_id);
        assert_eq!(events.last().unwrap().state, RunEventState::Failed);
    }
}
