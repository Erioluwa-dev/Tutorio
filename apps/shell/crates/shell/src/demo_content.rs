//! Canned content for the Demo agent: a three-concept outline, lessons, and six verified Python
//! exercises (practice + transfer per concept). The Demo agent authors these through the real
//! tool server, so they go through the same verification as any agent's work. `DemoSolver`
//! stands in for the independent solver: it knows only the canned references.

use contracts::{AgentKind, BoxFuture, ContractError, SolveRequest, Solver};
use serde_json::{Value, json};

pub struct Concept {
    pub key: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub misconception: &'static str,
    pub lesson: &'static str,
}

pub const CONCEPTS: [Concept; 3] = [
    Concept {
        key: "define",
        title: "Defining functions",
        description: "Name a piece of behaviour with def so it can be reused.",
        misconception: "Printing a value is the same as returning it",
        lesson: "A **function** gives a name to a piece of behaviour. You *define* it once with `def` and *call* it wherever you need it.\n\n## Example\n\n```python\ndef say_hi():\n    return \"hi\"\n\nprint(say_hi())  # hi\n```\n\n## What to notice\n\n- The body is indented under the `def` line.\n- `return` hands a value back to the caller; `print` only shows it.\n- A function that returns nothing gives back `None`.\n\n> Common mix-up: printing a value is not the same as returning it.\n",
    },
    Concept {
        key: "params",
        title: "Parameters and return values",
        description: "Pass data in through parameters and get a result out with return.",
        misconception: "Parameters keep their values between calls",
        lesson: "**Parameters** are names for a function's inputs. Each call fills them with fresh arguments.\n\n## Example\n\n```python\ndef add(a, b):\n    return a + b\n\nadd(2, 3)  # 5\nadd(10, 1) # 11\n```\n\n## What to notice\n\n- `a` and `b` exist only while the call runs.\n- The `return` value is what the call expression evaluates to.\n\n1. Read the example.\n2. Predict each result before running it.\n",
    },
    Concept {
        key: "compose",
        title: "Composing functions",
        description: "Build bigger behaviour by feeding one function's result into another.",
        misconception: "Composed functions run from left to right as written",
        lesson: "**Composition** feeds the result of one function straight into another.\n\n## Example\n\n```python\ndef inc(n):\n    return n + 1\n\ndef square(n):\n    return n * n\n\nsquare(inc(2))  # inc runs first: square(3) == 9\n```\n\n## What to notice\n\n- The innermost call runs first.\n- Small functions combine into bigger ones without repeating code.\n",
    },
];

pub struct CannedExercise {
    pub concept: usize,
    pub role: &'static str,
    pub title: &'static str,
    pub prompt: &'static str,
    pub path: &'static str,
    pub starter: &'static str,
    pub reference: &'static str,
    pub test_path: &'static str,
    pub tests: &'static str,
    pub hints: [&'static str; 2],
}

pub const EXERCISES: [CannedExercise; 6] = [
    CannedExercise {
        concept: 0,
        role: "practice",
        title: "Write greet()",
        prompt: "## Write `greet`\n\nOpen `greet.py` and finish `greet()` so it **returns** the string `\"Hello, world!\"`.\n\n- Do not print it; return it.\n",
        path: "greet.py",
        starter: "def greet():\n    # TODO: return the greeting\n    return None\n",
        reference: "def greet():\n    return \"Hello, world!\"\n",
        test_path: "test_greet.py",
        tests: "import unittest\nfrom greet import greet\n\n\nclass TestGreet(unittest.TestCase):\n    def test_returns_greeting(self):\n        self.assertEqual(greet(), \"Hello, world!\")\n\n    def test_same_every_call(self):\n        self.assertEqual(greet(), greet())\n",
        hints: [
            "What should the function hand back to whoever calls it?",
            "Use the return keyword with the exact text the task asks for.",
        ],
    },
    CannedExercise {
        concept: 0,
        role: "transfer",
        title: "A banner function",
        prompt: "## Write `banner`\n\nIn `banner.py`, define a function `banner()` that takes no arguments and **returns** the string `\"*** Welcome ***\"`.\n",
        path: "banner.py",
        starter: "# Define banner() here.\n",
        reference: "def banner():\n    return \"*** Welcome ***\"\n",
        test_path: "test_banner.py",
        tests: "import unittest\nimport banner as mod\n\n\nclass TestBanner(unittest.TestCase):\n    def test_defined(self):\n        self.assertTrue(callable(getattr(mod, \"banner\", None)))\n\n    def test_returns_text(self):\n        self.assertEqual(mod.banner(), \"*** Welcome ***\")\n",
        hints: [
            "Start with the def keyword, the name, and empty parentheses.",
            "The body is one line that hands back the text.",
        ],
    },
    CannedExercise {
        concept: 1,
        role: "practice",
        title: "Rectangle area",
        prompt: "## Write `rectangle_area`\n\nIn `area.py`, finish `rectangle_area(width, height)` so it **returns** the area of the rectangle (width times height).\n",
        path: "area.py",
        starter: "def rectangle_area(width, height):\n    # TODO: return the area\n    return 0\n",
        reference: "def rectangle_area(width, height):\n    return width * height\n",
        test_path: "test_area.py",
        tests: "import unittest\nfrom area import rectangle_area\n\n\nclass TestArea(unittest.TestCase):\n    def test_small(self):\n        self.assertEqual(rectangle_area(2, 3), 6)\n\n    def test_square(self):\n        self.assertEqual(rectangle_area(5, 5), 25)\n",
        hints: [
            "Both parameters are already named for you; use them.",
            "Multiply the two inputs and hand the product back.",
        ],
    },
    CannedExercise {
        concept: 1,
        role: "transfer",
        title: "Full name",
        prompt: "## Write `full_name`\n\nIn `names.py`, finish `full_name(first, last)` so it **returns** the first and last name joined by a single space, e.g. `full_name(\"Ada\", \"Lovelace\")` gives `\"Ada Lovelace\"`.\n",
        path: "names.py",
        starter: "def full_name(first, last):\n    # TODO: return the joined name\n    return \"\"\n",
        reference: "def full_name(first, last):\n    return first + \" \" + last\n",
        test_path: "test_names.py",
        tests: "import unittest\nfrom names import full_name\n\n\nclass TestNames(unittest.TestCase):\n    def test_ada(self):\n        self.assertEqual(full_name(\"Ada\", \"Lovelace\"), \"Ada Lovelace\")\n\n    def test_other(self):\n        self.assertEqual(full_name(\"Alan\", \"Turing\"), \"Alan Turing\")\n",
        hints: [
            "Strings can be glued together with the plus operator.",
            "Remember the space between the two names.",
        ],
    },
    CannedExercise {
        concept: 2,
        role: "practice",
        title: "Double, then add one",
        prompt: "## Write `double_then_add_one`\n\n`pipeline.py` already has `double(n)` and `add_one(n)`. Finish `double_then_add_one(n)` so it **returns** `add_one` applied to the result of `double(n)`.\n",
        path: "pipeline.py",
        starter: "def double(n):\n    return n * 2\n\n\ndef add_one(n):\n    return n + 1\n\n\ndef double_then_add_one(n):\n    # TODO: combine the two helpers\n    return n\n",
        reference: "def double(n):\n    return n * 2\n\n\ndef add_one(n):\n    return n + 1\n\n\ndef double_then_add_one(n):\n    return add_one(double(n))\n",
        test_path: "test_pipeline.py",
        tests: "import unittest\nfrom pipeline import double_then_add_one\n\n\nclass TestPipeline(unittest.TestCase):\n    def test_three(self):\n        self.assertEqual(double_then_add_one(3), 7)\n\n    def test_zero(self):\n        self.assertEqual(double_then_add_one(0), 1)\n",
        hints: [
            "Which helper has to run first?",
            "Pass the result of one helper straight into the other.",
        ],
    },
    CannedExercise {
        concept: 2,
        role: "transfer",
        title: "Announce",
        prompt: "## Write `announce`\n\n`text.py` has `clean(s)` (strips surrounding spaces) and `shout(s)` (upper-cases and adds `!`). Finish `announce(s)` so it **returns** `shout` applied to the cleaned text, e.g. `announce(\"  hi \")` gives `\"HI!\"`.\n",
        path: "text.py",
        starter: "def clean(s):\n    return s.strip()\n\n\ndef shout(s):\n    return s.upper() + \"!\"\n\n\ndef announce(s):\n    # TODO: combine clean and shout\n    return s\n",
        reference: "def clean(s):\n    return s.strip()\n\n\ndef shout(s):\n    return s.upper() + \"!\"\n\n\ndef announce(s):\n    return shout(clean(s))\n",
        test_path: "test_text.py",
        tests: "import unittest\nfrom text import announce\n\n\nclass TestAnnounce(unittest.TestCase):\n    def test_hi(self):\n        self.assertEqual(announce(\"  hi \"), \"HI!\")\n\n    def test_plain(self):\n        self.assertEqual(announce(\"go\"), \"GO!\")\n",
        hints: [
            "Clean first, then shout.",
            "The inner call's result becomes the outer call's argument.",
        ],
    },
];

/// Which canned concept a piece of tool text is about, by title; the first if none is named.
pub fn concept_named_in(text: &str) -> usize {
    CONCEPTS
        .iter()
        .position(|c| text.contains(c.title))
        .unwrap_or(0)
}

/// The canned exercise for a concept and role; review reuses the practice exercise.
pub fn exercise(concept: usize, role: &str) -> &'static CannedExercise {
    let role = if role == "transfer" {
        "transfer"
    } else {
        "practice"
    };
    EXERCISES
        .iter()
        .find(|e| e.concept == concept && e.role == role)
        .unwrap_or(&EXERCISES[0])
}

/// `create_course_outline` arguments: the canned chain define -> params -> compose.
pub fn outline_args(topic: &str, goal: &str, level: &str) -> Value {
    let concepts: Vec<Value> = CONCEPTS
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let prereq: Vec<&str> = if i == 0 {
                vec![]
            } else {
                vec![CONCEPTS[i - 1].key]
            };
            json!({
                "key": c.key,
                "title": c.title,
                "description": c.description,
                "prerequisites": prereq,
                "misconceptions": [c.misconception],
            })
        })
        .collect();
    json!({
        "topic": topic,
        "goal": goal,
        "level": level,
        "title": format!("{topic} (demo)"),
        "summary": format!("A canned walk-through for: {goal}"),
        "concepts": concepts,
    })
}

/// `create_exercise` arguments for a canned exercise.
pub fn exercise_args(concept_id: &str, role: &str, ex: &CannedExercise) -> Value {
    json!({
        "concept_id": concept_id,
        "role": role,
        "title": ex.title,
        "task": {
            "kind": "code",
            "language": "python",
            "prompt_markdown": ex.prompt,
            "starter": [{"path": ex.path, "content": ex.starter}],
            "reference": [{"path": ex.path, "content": ex.reference}],
            "hidden_tests": [{"path": ex.test_path, "content": ex.tests}],
        },
        "hints": ex.hints,
    })
}

/// The independent solver for Demo. It solves only the canned exercises (from the prompt it is
/// given, as any solver would) and approves rubric reviews; anything else gets no files, so it
/// fails verification honestly.
pub struct DemoSolver;

impl DemoSolver {
    fn answer(prompt: &str) -> String {
        if let Some(ex) = EXERCISES.iter().find(|e| prompt.contains(e.prompt.trim())) {
            return format!(
                "File: {}\n```python\n{}\n```\n",
                ex.path,
                ex.reference.trim_end()
            );
        }
        if prompt.contains("Reply with a single JSON object") {
            return "{\"ok\": true, \"reason\": \"clear\"}".to_string();
        }
        "The demo solver only knows its canned exercises.".to_string()
    }
}

impl Solver for DemoSolver {
    fn kind(&self) -> AgentKind {
        AgentKind::Demo
    }

    fn solve(&self, req: SolveRequest) -> BoxFuture<'_, Result<String, ContractError>> {
        let reply = Self::answer(&req.prompt);
        Box::pin(async move { Ok(reply) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solver_answers_canned_prompts_only() {
        for ex in &EXERCISES {
            let reply = DemoSolver::answer(&format!("## Task\n{}\n", ex.prompt.trim()));
            assert!(
                reply.starts_with(&format!("File: {}\n", ex.path)),
                "{reply}"
            );
            assert!(reply.contains(ex.reference.trim_end()));
        }
        assert!(DemoSolver::answer("Reply with a single JSON object").contains("\"ok\": true"));
        assert!(!DemoSolver::answer("something else").contains("File:"));
    }

    #[test]
    fn every_concept_has_practice_and_transfer() {
        for i in 0..CONCEPTS.len() {
            assert_eq!(exercise(i, "practice").concept, i);
            assert_eq!(exercise(i, "practice").role, "practice");
            assert_eq!(exercise(i, "transfer").role, "transfer");
            assert!(exercise(i, "transfer").test_path.starts_with("test"));
        }
    }
}
