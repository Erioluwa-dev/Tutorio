//! Where the learner stands and a week plan (K-006, D-40): readiness against their self-rating and target, mastery per
//! topic, and study sessions that fit their weekly hours. Everything is computed here, never by a model; it reads the
//! study record's existing readiness and mastery and changes nothing.

use contracts::{CourseId, MasteryState};
use serde::Serialize;
use serde_json::{Value, json};
use time::{Date, OffsetDateTime, macros::format_description};

use crate::workspace::Workspace;

/// The learner's 1-5 self-rating, as the setup card words it.
pub const PREPAREDNESS: [&str; 5] = ["Haven't started", "Shaky", "Getting there", "Mostly ready", "Exam-ready"];

pub const MIN_SESSION: u32 = 20;
pub const MAX_SESSION: u32 = 120;

#[derive(Clone, Debug)]
pub struct Topic {
    pub name: String,
    /// 0 not started, 1 introduced or slipping, 2 developing, 3 proficient, 4 mastered.
    pub mastery_level: u8,
    pub weight: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub day_label: String,
    pub topic: String,
    pub task: String,
    pub minutes: u32,
}

/// The week's sessions. The days are today and the next six, or up to the day before the exam when it is sooner
/// (`days_left` = days from today to the exam; 0 means today, so one day). The budget is `hours_per_week` minutes
/// pro rata to those days. It is cut into `n` equal sessions (rounded down to 5 minutes): at least one per day, more
/// when a day would pass 120 minutes, never so many that one drops under 20.
///
/// Scoring: a topic's priority is `weight * (5 - mastery_level)`, so a heavy topic the learner is weak on comes first
/// and a mastered one still earns light review. Sessions go to topics by the D'Hondt rule (each next session to the
/// topic with the highest `priority / (sessions it already has + 1)`, ties to the earlier topic), and are laid out in
/// that order across the days in turn, so the plan is deterministic and one topic does not fill a whole day.
pub fn week_plan(topics: &[Topic], days_left: Option<u32>, hours_per_week: u8, today: Date) -> Vec<Session> {
    if topics.is_empty() || hours_per_week == 0 {
        return Vec::new();
    }
    let days = days_left.map_or(7, |left| left.clamp(1, 7));
    let budget = u32::from(hours_per_week) * 60 * days / 7;
    if budget < MIN_SESSION {
        return Vec::new();
    }
    let count = days.max(budget.div_ceil(MAX_SESSION)).min(budget / MIN_SESSION);
    let minutes = (budget / count) / 5 * 5;
    let priority: Vec<u64> =
        topics.iter().map(|t| u64::from(t.weight.max(1)) * u64::from(5 - t.mastery_level.min(4))).collect();
    let mut given = vec![0u64; topics.len()];
    let mut sessions: Vec<(u32, Session)> = (0..count)
        .map(|index| {
            // Compare priority[a] / (given[a] + 1) without division.
            let pick = (0..topics.len())
                .reduce(|best, next| {
                    if priority[next] * (given[best] + 1) > priority[best] * (given[next] + 1) { next } else { best }
                })
                .unwrap_or(0);
            given[pick] += 1;
            let offset = index % days;
            let session = Session {
                day_label: day_label(today + time::Duration::days(i64::from(offset))),
                topic: topics[pick].name.clone(),
                task: task_for(topics[pick].mastery_level).to_owned(),
                minutes,
            };
            (offset, session)
        })
        .collect();
    // Day order, keeping the pick order within a day (the sort is stable).
    sessions.sort_by_key(|(offset, _)| *offset);
    sessions.into_iter().map(|(_, session)| session).collect()
}

fn day_label(day: Date) -> String {
    day.format(format_description!("[weekday repr:short] [day padding:none] [month repr:short]")).unwrap_or_default()
}

fn task_for(level: u8) -> &'static str {
    match level {
        0 => "Learn the basics from the notes",
        1 => "Work through the notes and examples",
        2 => "Practise questions",
        3 => "Mixed practice under time",
        _ => "Quick review",
    }
}

pub fn mastery_level(state: MasteryState) -> u8 {
    match state {
        MasteryState::Unknown => 0,
        MasteryState::Introduced | MasteryState::Regressed => 1,
        MasteryState::Developing => 2,
        MasteryState::Proficient => 3,
        MasteryState::Mastered => 4,
    }
}

pub fn mastery_label(state: MasteryState) -> &'static str {
    match state {
        MasteryState::Unknown => "Not started",
        MasteryState::Introduced => "Introduced",
        MasteryState::Developing => "Developing",
        MasteryState::Proficient => "Proficient",
        MasteryState::Mastered => "Mastered",
        MasteryState::Regressed => "Slipping",
    }
}

/// The self-rating band a measured percent falls in, 1-5: under 25, 25-49, 50-69, 70-84, 85 and over. The cut at 70
/// is the A grade, so "Mostly ready" starts where the usual target does.
pub fn measured_band(percent: u8) -> u8 {
    match percent {
        85.. => 5,
        70..=84 => 4,
        50..=69 => 3,
        25..=49 => 2,
        _ => 1,
    }
}

/// The plan view for a course as of today.
pub fn plan_view(workspace: &Workspace, course: CourseId) -> Result<Value, String> {
    let source = crate::study::plan_source(workspace, course)?;
    let mut view = compose(&source, OffsetDateTime::now_utc().date());
    view["courseId"] = json!(course);
    Ok(view)
}

/// The plan view from the study record's numbers. Measured is the readiness percent, and only once graded work exists.
pub fn compose(source: &crate::study::PlanSource, today: Date) -> Value {
    let measured = source.graded.then_some(source.readiness_percent);
    let self_rated = source.preparedness.filter(|p| (1..=5).contains(p));
    let gap = measured.map(|m| i32::from(source.target_percent) - i32::from(m));
    let verdict = match (measured, gap) {
        (Some(m), Some(gap)) if gap > 0 => {
            let unit = if gap == 1 { "point" } else { "points" };
            format!("You're at {m}%, {gap} {unit} short of your target")
        }
        (Some(m), _) => format!("You're at {m}%: on target"),
        _ => "Not measured yet. Take a diagnostic to see where you stand.".to_owned(),
    };
    let self_rating_note = match (self_rated, measured) {
        (Some(rated), Some(m)) => {
            let label = PREPAREDNESS[usize::from(rated - 1)];
            let band = measured_band(m);
            let measured_label = PREPAREDNESS[usize::from(band - 1)];
            Some(match rated.cmp(&band) {
                std::cmp::Ordering::Equal => format!("You rated yourself '{label}'. That was about right."),
                std::cmp::Ordering::Greater => format!(
                    "You rated yourself '{label}'. Your work so far puts you at '{measured_label}', so there is more to do than you thought."
                ),
                std::cmp::Ordering::Less => format!(
                    "You rated yourself '{label}'. Your work so far puts you at '{measured_label}': you are further along than you thought."
                ),
            })
        }
        _ => None,
    };
    let total_weight: u32 = source.topics.iter().map(|(_, _, w)| *w).sum::<u32>().max(1);
    let topics: Vec<Topic> = source
        .topics
        .iter()
        .map(|(name, state, weight)| Topic { name: name.clone(), mastery_level: mastery_level(*state), weight: *weight })
        .collect();
    let days_left = source
        .exam_date
        .as_deref()
        .and_then(|date| Date::parse(date, format_description!("[year]-[month]-[day]")).ok())
        .map(|exam| (exam - today).whole_days())
        // A past exam date plans an ordinary week.
        .and_then(|days| u32::try_from(days).ok());
    let plan = source.hours_per_week.map(|hours| week_plan(&topics, days_left, hours, today)).unwrap_or_default();
    let total_minutes: u32 = plan.iter().map(|s| s.minutes).sum();
    json!({
        "measuredPercent": measured,
        "measuredLabel": measured.map_or_else(|| "Not measured yet".to_owned(), |m| format!("{m}%")),
        "selfRated": self_rated.map(|p| json!({"value": p, "label": PREPAREDNESS[usize::from(p - 1)]})),
        "targetPercent": source.target_percent,
        "targetGrade": crate::study::grade_for_percent(source.target_percent),
        "grade": measured.map(crate::study::grade_for_percent),
        "gapPoints": gap.map(|g| g.max(0)),
        "verdict": verdict,
        "selfRatingNote": self_rating_note,
        "topics": source.topics.iter().map(|(name, state, weight)| json!({
            "name": name, "mastery": mastery_label(*state), "weightPercent": weight * 100 / total_weight,
        })).collect::<Vec<_>>(),
        "hoursPerWeek": source.hours_per_week,
        "daysLeft": days_left,
        "plan": plan,
        "totalMinutes": total_minutes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::study::PlanSource;
    use time::macros::date;

    fn topic(name: &str, mastery_level: u8, weight: u32) -> Topic {
        Topic { name: name.into(), mastery_level, weight }
    }

    fn minutes_by_topic(plan: &[Session], name: &str) -> u32 {
        plan.iter().filter(|s| s.topic == name).map(|s| s.minutes).sum()
    }

    #[test]
    fn week_plan_keeps_to_the_hours_and_session_lengths() {
        let topics = [topic("A", 0, 3), topic("B", 2, 1), topic("C", 4, 1)];
        for hours in [1u8, 2, 5, 9, 17, 40, 80] {
            let plan = week_plan(&topics, None, hours, date!(2026 - 12 - 09));
            let total: u32 = plan.iter().map(|s| s.minutes).sum();
            assert!(total <= u32::from(hours) * 60, "{hours}h: {total}");
            assert!(plan.iter().all(|s| (MIN_SESSION..=MAX_SESSION).contains(&s.minutes)), "{hours}h: {plan:?}");
            assert!(!plan.is_empty());
        }
        let plan = week_plan(&topics, None, 10, date!(2026 - 12 - 09));
        let days: std::collections::BTreeSet<_> = plan.iter().map(|s| s.day_label.clone()).collect();
        assert_eq!(days.len(), 7, "spread over the week: {plan:?}");
        assert_eq!(plan[0].day_label, "Wed 9 Dec");
        assert_eq!(plan, week_plan(&topics, None, 10, date!(2026 - 12 - 09)), "deterministic");
    }

    #[test]
    fn week_plan_favours_weak_heavy_topics() {
        let topics =
            [topic("Strong light", 4, 1), topic("Weak heavy", 0, 4), topic("Weak light", 0, 1), topic("Strong heavy", 4, 4)];
        let plan = week_plan(&topics, None, 12, date!(2026 - 12 - 09));
        let weak_heavy = minutes_by_topic(&plan, "Weak heavy");
        assert!(weak_heavy > minutes_by_topic(&plan, "Weak light"));
        assert!(weak_heavy > minutes_by_topic(&plan, "Strong heavy"));
        assert!(minutes_by_topic(&plan, "Strong heavy") >= minutes_by_topic(&plan, "Strong light"));
        assert_eq!(plan[0].topic, "Weak heavy");
        assert_eq!(plan[0].task, "Learn the basics from the notes");
    }

    #[test]
    fn week_plan_uses_fewer_days_before_a_close_exam_and_nothing_without_topics() {
        let topics = [topic("A", 1, 1), topic("B", 2, 1)];
        let plan = week_plan(&topics, Some(3), 14, date!(2026 - 12 - 09));
        let days: std::collections::BTreeSet<_> = plan.iter().map(|s| s.day_label.as_str()).collect();
        assert_eq!(days, ["Fri 11 Dec", "Thu 10 Dec", "Wed 9 Dec"].into_iter().collect());
        assert!(plan.iter().map(|s| s.minutes).sum::<u32>() <= 14 * 60 * 3 / 7);
        let today_only = week_plan(&topics, Some(0), 7, date!(2026 - 12 - 09));
        assert!(!today_only.is_empty() && today_only.iter().all(|s| s.day_label == "Wed 9 Dec"));
        assert!(week_plan(&[], None, 10, date!(2026 - 12 - 09)).is_empty());
    }

    fn source(graded: bool, percent: u8, preparedness: Option<u8>) -> PlanSource {
        PlanSource {
            exam_date: Some("2026-12-12".into()),
            target_percent: 70,
            preparedness,
            hours_per_week: Some(7),
            readiness_percent: percent,
            graded,
            topics: vec![
                ("Mean and median".into(), MasteryState::Developing, 3),
                ("Confidence intervals".into(), MasteryState::Unknown, 1),
            ],
        }
    }

    #[test]
    fn compose_shows_not_measured_before_graded_work() {
        let view = compose(&source(false, 0, Some(2)), date!(2026 - 12 - 09));
        assert_eq!(view["measuredPercent"], Value::Null);
        assert_eq!(view["measuredLabel"], "Not measured yet");
        assert_eq!(view["gapPoints"], Value::Null);
        assert_eq!(view["selfRatingNote"], Value::Null);
        assert_eq!(view["selfRated"], json!({"value": 2, "label": "Shaky"}));
        assert!(view["verdict"].as_str().unwrap().starts_with("Not measured yet"));
        assert_eq!(
            view["topics"],
            json!([
                {"name": "Mean and median", "mastery": "Developing", "weightPercent": 75},
                {"name": "Confidence intervals", "mastery": "Not started", "weightPercent": 25},
            ])
        );
        assert_eq!(view["daysLeft"], 3);
        let sum: u64 = view["plan"].as_array().unwrap().iter().map(|s| s["minutes"].as_u64().unwrap()).sum();
        assert_eq!(view["totalMinutes"], sum);
        assert!(sum > 0);
    }

    #[test]
    fn compose_gives_the_gap_verdict_and_self_rating_note() {
        let view = compose(&source(true, 48, Some(2)), date!(2026 - 12 - 09));
        assert_eq!((view["measuredPercent"].as_u64(), view["gapPoints"].as_u64()), (Some(48), Some(22)));
        assert_eq!(view["verdict"], "You're at 48%, 22 points short of your target");
        assert_eq!(view["grade"], "D");
        assert_eq!(view["selfRatingNote"], "You rated yourself 'Shaky'. That was about right.");

        let over = compose(&source(true, 48, Some(4)), date!(2026 - 12 - 09));
        assert!(over["selfRatingNote"].as_str().unwrap().contains("more to do than you thought"), "{over}");
        let under = compose(&source(true, 48, Some(1)), date!(2026 - 12 - 09));
        assert!(under["selfRatingNote"].as_str().unwrap().contains("further along than you thought"), "{under}");

        let met = compose(&source(true, 75, Some(4)), date!(2026 - 12 - 09));
        assert_eq!((met["verdict"].as_str(), met["gapPoints"].as_u64()), (Some("You're at 75%: on target"), Some(0)));
    }

    #[test]
    fn compose_says_point_for_a_one_point_gap() {
        let view = compose(&source(true, 69, None), date!(2026 - 12 - 09));
        assert_eq!(view["verdict"], "You're at 69%, 1 point short of your target");
    }

    #[test]
    fn plan_view_reads_a_course_and_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        crate::study::init(&workspace.connection().unwrap()).unwrap();
        let course = workspace.create_course("STA111").unwrap().id;
        crate::study::load_pilot_with_longer_diagnostic(&workspace, course, 0).unwrap();
        let before = crate::study::change(&workspace, course, None).unwrap();
        let view = plan_view(&workspace, course).unwrap();
        assert_eq!(view["measuredPercent"], Value::Null);
        assert_eq!(view["measuredLabel"], "Not measured yet");
        assert_eq!(view["courseId"], json!(course));
        assert!(!view["topics"].as_array().unwrap().is_empty());
        assert_eq!(crate::study::change(&workspace, course, None).unwrap()["attempts"], before["attempts"]);
    }
}
