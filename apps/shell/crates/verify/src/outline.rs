use std::collections::{HashMap, HashSet};

use contracts::{ConceptId, Course};

pub const MIN_CONCEPTS: usize = 2;
pub const MAX_CONCEPTS: usize = 12;

/// Checks an agent-written outline: 2 to 12 concepts, unique non-empty titles, prerequisites that
/// name concepts of this course, and no cycles. Returns every problem found so the agent can fix
/// them in one retry; `Ok` when the outline is usable.
pub fn check_outline(course: &Course) -> Result<(), Vec<String>> {
    let mut problems = Vec::new();
    let n = course.concepts.len();
    if !(MIN_CONCEPTS..=MAX_CONCEPTS).contains(&n) {
        problems.push(format!(
            "a course needs between {MIN_CONCEPTS} and {MAX_CONCEPTS} concepts, this has {n}"
        ));
    }
    if course.title.trim().is_empty() {
        problems.push("the course title is empty".to_string());
    }

    let mut ids: HashMap<ConceptId, usize> = HashMap::new();
    let mut titles: HashSet<String> = HashSet::new();
    for (i, c) in course.concepts.iter().enumerate() {
        if ids.insert(c.id, i).is_some() {
            problems.push(format!("concept id of `{}` is used twice", c.title));
        }
        let key = c.title.trim().to_lowercase();
        if key.is_empty() {
            problems.push(format!("concept {} has an empty title", i + 1));
        } else if !titles.insert(key) {
            problems.push(format!(
                "concept title `{}` is used more than once",
                c.title.trim()
            ));
        }
    }

    for c in &course.concepts {
        let mut seen = HashSet::new();
        for p in &c.prerequisites {
            if *p == c.id {
                problems.push(format!("`{}` lists itself as a prerequisite", c.title));
            } else if !ids.contains_key(p) {
                problems.push(format!(
                    "`{}` has a prerequisite that is not a concept of this course",
                    c.title
                ));
            } else if !seen.insert(*p) {
                problems.push(format!("`{}` lists the same prerequisite twice", c.title));
            }
        }
    }

    // Kahn's algorithm: whatever cannot be placed is on or behind a cycle.
    let mut placed: HashSet<ConceptId> = HashSet::new();
    loop {
        let before = placed.len();
        for c in &course.concepts {
            if !placed.contains(&c.id)
                && c.prerequisites
                    .iter()
                    .all(|p| placed.contains(p) || !ids.contains_key(p) || *p == c.id)
            {
                placed.insert(c.id);
            }
        }
        if placed.len() == before {
            break;
        }
    }
    let stuck: Vec<&str> = course
        .concepts
        .iter()
        .filter(|c| !placed.contains(&c.id))
        .map(|c| c.title.trim())
        .collect();
    if !stuck.is_empty() {
        problems.push(format!(
            "prerequisites form a cycle involving: {}",
            stuck.join(", ")
        ));
    }

    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use contracts::{Concept, CourseId, CourseRequest, Level};
    use time::OffsetDateTime;

    fn concept(title: &str, prereqs: &[ConceptId]) -> Concept {
        Concept {
            id: ConceptId::new(),
            title: title.into(),
            description: "d".into(),
            prerequisites: prereqs.to_vec(),
            misconceptions: vec![],
        }
    }

    fn course(concepts: Vec<Concept>) -> Course {
        Course {
            id: CourseId::new(),
            request: CourseRequest {
                topic: "t".into(),
                goal: "g".into(),
                level: Level::Beginner,
            },
            title: "Title".into(),
            summary: "s".into(),
            concepts,
            created_at: OffsetDateTime::UNIX_EPOCH,
            author: "test".into(),
        }
    }

    fn problems(c: &Course) -> String {
        check_outline(c)
            .err()
            .map(|v| v.join(" | "))
            .unwrap_or_default()
    }

    #[test]
    fn valid_dag_passes() {
        let a = concept("Variables", &[]);
        let b = concept("Functions", &[a.id]);
        let c = concept("Recursion", &[b.id, a.id]);
        assert!(check_outline(&course(vec![a, b, c])).is_ok());
    }

    #[test]
    fn concept_count_bounds() {
        assert!(problems(&course(vec![concept("only", &[])])).contains("between 2 and 12"));
        let many: Vec<Concept> = (0..13).map(|i| concept(&format!("c{i}"), &[])).collect();
        assert!(problems(&course(many)).contains("between 2 and 12"));
        let twelve: Vec<Concept> = (0..12).map(|i| concept(&format!("c{i}"), &[])).collect();
        assert!(check_outline(&course(twelve)).is_ok());
    }

    #[test]
    fn duplicate_titles_ignore_case_and_padding() {
        let c = course(vec![concept("Loops", &[]), concept("  loops ", &[])]);
        assert!(problems(&c).contains("more than once"));
    }

    #[test]
    fn unknown_self_and_repeated_prerequisites() {
        let mut a = concept("a", &[]);
        a.prerequisites = vec![a.id, ConceptId::new()];
        let b = concept("b", &[]);
        let p = problems(&course(vec![a, b]));
        assert!(p.contains("itself"), "{p}");
        assert!(p.contains("not a concept of this course"), "{p}");
    }

    #[test]
    fn cycles_are_rejected() {
        let mut a = concept("a", &[]);
        let mut b = concept("b", &[]);
        let c = concept("c", &[]);
        a.prerequisites = vec![b.id];
        b.prerequisites = vec![a.id];
        let p = problems(&course(vec![a, b, c]));
        assert!(p.contains("cycle involving: a, b"), "{p}");
    }
}
