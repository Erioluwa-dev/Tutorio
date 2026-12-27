use super::{Activity, BTreeMap, Concept, Key, Kind, Question, Subject};
use crate::notes_pdf::Formula;
use contracts::ConceptId;

pub fn catalog(subject: Subject) -> (Vec<Concept>, Vec<Activity>) {
    let mut concepts = Vec::new();
    let mut activities = Vec::new();
    match subject {
        Subject::Statistics => {
            let mut first = concept(
                "Confidence intervals",
                "A confidence interval reports uncertainty in an estimate. If we repeat the sampling process, a 95% procedure produces intervals that contain the fixed true parameter in about 95% of those repetitions.",
                "A study estimates mean sleep at 7.1 hours, with a 95% interval of 6.8–7.4. Report the estimate and interval together. A larger sample usually narrows this interval under comparable conditions.",
                choice(
                    "A margin of error is proportional to 1/√n. How does it change if the sample size n quadruples and everything else stays the same?",
                    &[
                        "It becomes half as large",
                        "It becomes a quarter as large",
                        "It doubles",
                    ],
                    0,
                    "Quadrupling the sample size doubles the square root in the denominator, which halves the margin of error.",
                ),
            );
            first.body = "## Interpreting confidence\n\nA confidence interval pairs a point estimate $\\bar{x}$ with a margin of error $E$:\n\n$$\\bar{x} \\pm z^* \\frac{s}{\\sqrt{n}}$$\n\n- Increasing sample size $n$ shrinks uncertainty proportional to $1/\\sqrt{n}$.\n- Raising confidence (for example from 90% to 99%) increases $z^*$ and widens the interval.".into();
            first.formulas = vec![
                Formula {
                    latex: r"\mathrm{CI} = \bar{x} \pm z^* \frac{s}{\sqrt{n}}".into(),
                    meaning: "Confidence interval for a population mean".into(),
                },
                Formula {
                    latex: r"\mathrm{SE}(\bar{x}) = \frac{s}{\sqrt{n}}".into(),
                    meaning: "Standard error of the sample mean".into(),
                },
            ];
            add(
                &mut activities,
                &first,
                "interval",
                [
                    choice(
                        "What does 95% describe?",
                        &[
                            "How often the procedure captures the parameter",
                            "How many individual values fall in the interval",
                            "The chance that this fixed parameter moves",
                        ],
                        0,
                        "Confidence refers to repeated use of the procedure. It does not describe the fraction of individual observations.",
                    ),
                    choice(
                        "Which single change usually produces a narrower interval?",
                        &[
                            "Increasing the confidence level",
                            "Collecting a larger comparable sample",
                        ],
                        1,
                        "A larger comparable sample reduces sampling uncertainty. A higher confidence level generally widens the interval.",
                    ),
                    choice(
                        "A classmate claims that 95% of customer wait times fall in a 95% interval for the average wait. How should you respond?",
                        &[
                            "The interval estimates the average, not individual wait times",
                            "That is correct if the sample is large",
                        ],
                        0,
                        "An interval for the mean is about uncertainty in the average, not the spread of individual values.",
                    ),
                    choice(
                        "A second clinic repeats the same sampling procedure. Must its interval equal yours?",
                        &["Yes", "No, samples can produce different intervals"],
                        1,
                        "Different samples produce different estimates and intervals, even when the method is unchanged.",
                    ),
                    choice(
                        "What happens to margin of error if confidence increases while the sample stays the same?",
                        &["It usually grows", "It always drops to zero"],
                        0,
                        "Higher confidence generally requires a wider margin of error.",
                    ),
                ],
                written(
                    "Write 80–150 words interpreting the 95% confidence interval 6.8–7.4 hours for mean sleep.",
                    &[
                        "Name the population mean being estimated",
                        "State the interval and units",
                        "Explain repeated sampling coverage",
                    ],
                ),
            );
            concepts.push(first);

            let mut next = concept(
                "Mean and median",
                "The mean divides the sum by the number of values. The median is the middle of the sorted values, or the mean of the middle two for an even number of values. The median is usually less sensitive to an extreme value.",
                "For 2, 4, 5, 9, 30 the mean is 10 and the median is 5. Replacing 30 with 100 changes the mean, while the median stays 5.",
                number(
                    "The data are 4, 6, 8, and 10. If 10 is replaced with 30, what is the new median?",
                    7.0,
                    "The middle values remain 6 and 8. Their average is 7.",
                ),
            );
            next.body = "## Choosing a measure of centre\n\n- Use the **mean** $\\bar{x}$ when observations are roughly symmetric without extreme outliers.\n- Use the **median** $\\tilde{x}$ when skewed values (such as incomes or housing prices) would pull the average.".into();
            next.formulas = vec![
                Formula {
                    latex: r"\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i".into(),
                    meaning: "Sample mean of n observations".into(),
                },
                Formula {
                    latex: r"\tilde{x} = \frac{x_{(n/2)} + x_{(n/2 + 1)}}{2}".into(),
                    meaning: "Median for an even number of sorted observations".into(),
                },
            ];
            add(
                &mut activities,
                &next,
                "centers",
                [
                    number(
                        "What is the median of 1, 3, 5, 11, 30?",
                        5.0,
                        "Sort the values and take the third.",
                    ),
                    number(
                        "What is the mean of 2, 6, 8, 12?",
                        7.0,
                        "Add the four values and divide by four.",
                    ),
                    choice(
                        "Which summary better describes a typical household income when a few households earn much more than everyone else?",
                        &["Median", "Mean"],
                        0,
                        "The median is less influenced by very high values.",
                    ),
                    number(
                        "What is the median of 3, 9, 12, 20?",
                        10.5,
                        "Average the two middle values, 9 and 12.",
                    ),
                    number(
                        "What is the mean of 3, 5, 10?",
                        6.0,
                        "The sum is 18. Divide by three.",
                    ),
                ],
                written(
                    "Explain when a median is useful. Give a numerical example with an extreme observation and show how both summaries behave.",
                    &[
                        "Show your values and calculations",
                        "Explain the effect of the extreme observation",
                        "Connect the example to a practical choice",
                    ],
                ),
            );
            concepts.push(next);
        }
        Subject::History => {
            let first = concept(
                "Evaluating historical sources",
                "A primary source comes from the time or experience under study. Evaluate its origin, purpose, audience, and limits. Corroboration means comparing it with independent evidence.",
                "A letter from a factory worker and a factory owner's report can both be primary sources. Compare what each observed directly, what each had reason to emphasize, and where their accounts agree.",
                choice(
                    "Two articles describe the same 1912 strike and both cite the same telegram. Which source would offer independent corroboration?",
                    &[
                        "A dated letter from a worker who saw the strike",
                        "A third article quoting the same telegram",
                    ],
                    0,
                    "The worker's firsthand letter supplies evidence independent of the telegram.",
                ),
            );
            add(
                &mut activities,
                &first,
                "sources",
                [
                    choice(
                        "Which is a primary source for studying a strike in 1912?",
                        &[
                            "A diary kept by a striker in 1912",
                            "A textbook published in 2010",
                        ],
                        0,
                        "The diary was produced during the event by a participant.",
                    ),
                    choice(
                        "What would best corroborate a newspaper account of a protest?",
                        &[
                            "A separate account by an independent eyewitness",
                            "A reprint of the same newspaper story",
                        ],
                        0,
                        "A reprint repeats the first account, so it offers no independent corroboration.",
                    ),
                    choice(
                        "A company report describes working conditions as excellent. What question is most useful before relying on it?",
                        &[
                            "Who commissioned it and whom was it written for?",
                            "Was the report printed on heavy paper?",
                        ],
                        0,
                        "Purpose and audience help explain the claims a source chooses to emphasize.",
                    ),
                    choice(
                        "Two independent eyewitnesses disagree on the size of a crowd. What should you do?",
                        &[
                            "Drop both accounts",
                            "Compare vantage points and look for more evidence",
                        ],
                        1,
                        "Disagreement is a reason to examine each source and seek corroboration.",
                    ),
                    choice(
                        "Which fact most directly limits a diary author's claim to know what happened in a closed meeting?",
                        &["The author was outside", "The diary has handwritten pages"],
                        0,
                        "A person outside the meeting could not directly observe it.",
                    ),
                ],
                written(
                    "Using the fictional worker's letter and owner's report described in the lesson, write a paragraph explaining what each could tell a historian and one limit of each.",
                    &[
                        "Compare the origins of the two sources",
                        "Support a claim with each source",
                        "Identify at least one limitation and a way to corroborate it",
                    ],
                ),
            );
            concepts.push(first);
        }
        Subject::Programming => {
            let first = concept(
                "Aggregating data in SQL",
                "AVG calculates the arithmetic mean across the non-null values in the selected rows. GROUP BY changes a single result for a whole table into one result per group.",
                "For scores 10, 20, and NULL, AVG(score) returns 15. A query such as SELECT AVG(score) FROM results WHERE score > 0 limits the rows before computing the mean.",
                choice(
                    "The scores in class A are 2, 8, and NULL. Class B contains 30. What is AVG(score) for class A after grouping by class?",
                    &["5", "10", "13.33"],
                    0,
                    "The class A group contains two non-null scores. Their average is (2 + 8) / 2.",
                ),
            );
            let mut assignment = number("", 0.0, "");
            assignment.prompt = "Write one read-only SQL SELECT query that returns the average of the non-null scores as one numeric cell. Use the table scores with the column points.".into();
            assignment.key = Key::SqlQuery;
            assignment.feedback = "The query must return one numeric value matching the mean on different score tables, including empty data represented by NULL.".into();
            add(
                &mut activities,
                &first,
                "sql",
                [
                    choice(
                        "What does AVG do with NULL input values?",
                        &["Ignores them", "Treats every NULL as zero"],
                        0,
                        "NULL indicates missing data and AVG ignores it.",
                    ),
                    number(
                        "What is AVG for 2, 6, NULL?",
                        4.0,
                        "Only two values contribute to the average.",
                    ),
                    choice(
                        "What does GROUP BY classroom do to an AVG query?",
                        &[
                            "Returns one average per classroom",
                            "Returns an average per source row",
                        ],
                        0,
                        "The aggregate produces one result per group.",
                    ),
                    number(
                        "What is AVG for 3, 3, 9, NULL?",
                        5.0,
                        "The sum of non-null scores is 15 across three scores.",
                    ),
                    choice(
                        "Which SQL clause controls the rows that feed AVG?",
                        &["WHERE", "ORDER BY"],
                        0,
                        "WHERE filters rows before the aggregate runs.",
                    ),
                ],
                assignment,
            );
            concepts.push(first);
        }
    }
    (concepts, activities)
}

fn concept(title: &str, summary: &str, example: &str, course_exam_question: Question) -> Concept {
    Concept {
        id: ConceptId::new(),
        title: title.into(),
        summary: summary.into(),
        body: String::new(),
        formulas: Vec::new(),
        example: example.into(),
        source: "Tutorio pilot lesson".into(),
        studied: false,
        course_exam_question: Some(course_exam_question),
        course_exam_questions: Vec::new(),
        diagrams: Vec::new(),
    }
}

pub(super) fn add(
    activities: &mut Vec<Activity>,
    concept: &Concept,
    id: &str,
    questions: [Question; 5],
    assignment: Question,
) {
    add_sets(
        activities,
        concept,
        id,
        questions.map(|question| vec![question]),
        vec![assignment],
    );
}

pub(super) fn add_sets(
    activities: &mut Vec<Activity>,
    concept: &Concept,
    id: &str,
    questions: [Vec<Question>; 5],
    assignments: Vec<Question>,
) {
    let [diagnostic, practice, quiz, review, exam] = questions;
    let assignment_count = assignments.len();
    let mut sets = vec![
        (
            Kind::Diagnostic,
            "Diagnostic".to_owned(),
            "Answer independently so the tutor can find any gaps.",
            diagnostic,
            "diagnostic".to_owned(),
        ),
        (
            Kind::Practice,
            "Guided practice".to_owned(),
            "Try each question. You may refer to the lesson and mark the attempt as assisted.",
            practice,
            "practice".to_owned(),
        ),
        (
            Kind::Quiz,
            "Transfer quiz".to_owned(),
            "Apply the idea to a new example without looking up the answer.",
            quiz,
            "quiz".to_owned(),
        ),
    ];
    // The first assignment keeps the usual id so older courses and links still match.
    for (index, assignment) in assignments.into_iter().enumerate() {
        let (title, suffix) = if index == 0 {
            (if assignment_count > 1 { "Assignment 1" } else { "Assignment" }.to_owned(), "assignment".to_owned())
        } else {
            (format!("Assignment {}", index + 1), format!("assignment-{}", index + 1))
        };
        sets.push((
            Kind::Assignment,
            title,
            "Hand in your own work in the response field. The question states what to include.",
            vec![assignment],
            suffix,
        ));
    }
    sets.push((
        Kind::Review,
        "Recall review".to_owned(),
        "Try to answer from memory before reopening the note.",
        review,
        "review".to_owned(),
    ));
    sets.push((
        Kind::Exam,
        "Timed mock".to_owned(),
        "Complete this short mock in two minutes. Feedback appears after submission or when time runs out.",
        exam,
        "exam".to_owned(),
    ));
    for (kind, title, instructions, questions, suffix) in sets {
        let Some(first) = questions.first() else {
            continue;
        };
        let format = match &first.key {
            Key::Rubric(_) => "written",
            Key::SqlQuery => "sql",
            Key::Number(_) => "number",
            _ => "choice",
        };
        activities.push(Activity {
            id: format!("{id}-{suffix}"),
            concept_id: concept.id,
            kind,
            title: format!("{title} · {}", concept.title),
            instructions: instructions.into(),
            format: format.into(),
            allowed_help: matches!(kind, Kind::Practice | Kind::Assignment),
            duration_minutes: (kind == Kind::Exam).then_some(2),
            questions,
            mock_concepts: BTreeMap::new(),
        });
    }
}

fn choice(prompt: &str, choices: &[&str], index: usize, feedback: &str) -> Question {
    Question {
        id: "q1".into(),
        prompt: prompt.into(),
        choices: choices.iter().map(|choice| (*choice).into()).collect(),
        points: 1,
        key: Key::Exact(choices[index].into()),
        feedback: feedback.into(),
        diagram: None,
        evidence: Vec::new(),
        check: None,
    }
}

fn number(prompt: &str, answer: f64, feedback: &str) -> Question {
    Question {
        id: "q1".into(),
        prompt: prompt.into(),
        choices: Vec::new(),
        points: 1,
        key: Key::Number(answer),
        feedback: feedback.into(),
        diagram: None,
        evidence: Vec::new(),
        check: None,
    }
}

fn written(prompt: &str, rubric: &[&str]) -> Question {
    Question {
        id: "q1".into(),
        prompt: prompt.into(),
        choices: Vec::new(),
        points: 3,
        key: Key::Rubric(rubric.iter().map(|criterion| (*criterion).into()).collect()),
        feedback: "Add your answer before handing in the assignment.".into(),
        diagram: None,
        evidence: Vec::new(),
        check: None,
    }
}
