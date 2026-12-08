//! Dev Mode thinking level (Low, Auto, High) and the limits every agent run carries (D-39, A-015).
//!
//! The whole level-to-CLI mapping is `TABLE` below, and the limits are `Limits`. Nothing here costs credits: Dev
//! Mode runs on the learner's own CLI account, and the limits exist to stop a stuck agent, not to save money.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Low,
    #[default]
    Auto,
    High,
}

impl Level {
    pub const ALL: [Level; 3] = [Level::Low, Level::Auto, Level::High];

    pub fn id(self) -> &'static str {
        match self {
            Level::Low => "low",
            Level::Auto => "auto",
            Level::High => "high",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Level::Low => "Low",
            Level::Auto => "Auto",
            Level::High => "High",
        }
    }

    fn summary(self) -> &'static str {
        match self {
            Level::Low => "Quicker replies: the tutor reasons as little as its own settings allow.",
            Level::Auto => "The tutor's own default. Nothing is changed.",
            Level::High => "Slower, more careful replies: the tutor reasons as much as it offers at a normal setting.",
        }
    }
}

/// One CLI's thinking settings: the extra arguments for Low, Auto and High, in that order. Auto is the CLI's own
/// default, so it adds nothing. An agent with no row (or `None`) has no such setting and the level does nothing for it.
struct Row {
    agent: &'static str,
    flags: Option<[&'static [&'static str]; 3]>,
    /// Where the flags were checked, kept next to them so a later change re-checks the same place.
    source: &'static str,
}

/// The only place the level is mapped. Effort flags only, never a pinned model id: each CLI keeps choosing its own
/// model, so a new model needs no change here.
const TABLE: [Row; 4] = [
    Row {
        agent: "claude",
        // Checked with `claude --help` (2.1.339): `--effort <level>` takes low, medium, high, xhigh, max.
        // High stops at `high`; `xhigh` and `max` are left to the learner's own settings.
        flags: Some([&["--effort", "low"], &[], &["--effort", "high"]]),
        source: "claude --help (2.1.339): --effort <level>",
    },
    Row {
        agent: "codex",
        // Not set: developers.openai.com was blocked (HTTP 403 from the egress proxy) on 2026-12-08, so no flag was
        // read from the page. `-c model_reasoning_effort=<level>` was suggested but not confirmed; re-check, then
        // map it. run_codex puts the level before the trailing `-` (the prompt), where `-c` is accepted.
        flags: None,
        source: "unverified: developers.openai.com/codex/cli/reference unreachable (403) on 2026-12-08",
    },
    Row {
        agent: "antigravity",
        // https://antigravity.google/docs/cli-reference (read 2026-12-08): "--effort — Set the reasoning effort for
        // the current CLI session (low through max, depending on the model)." High stops at `high`. run_agy puts the
        // level before `-p <prompt>`.
        flags: Some([&["--effort", "low"], &[], &["--effort", "high"]]),
        source: "antigravity.google/docs/cli-reference, 2026-12-08: --effort (low through max, depending on the model)",
    },
    Row {
        agent: "opencode",
        // https://opencode.ai/docs/models (read 2026-12-08), Variants: the only per-run setting is a model variant,
        // `opencode run --model openai/<model>#high`, which needs a pinned model id. opencode.ai/docs/cli lists no
        // `--variant`, `--effort` or `--thinking` flag. Pinning a model is against the rule above, so none is set.
        flags: None,
        source: "opencode.ai/docs/cli and /models, 2026-12-08: no effort flag; variants need a pinned model (--model provider/model#variant)",
    },
];

fn row(agent: &str) -> Option<&'static Row> {
    TABLE.iter().find(|row| row.agent == agent)
}

/// The arguments that carry `level` to `agent`'s CLI; empty when the CLI has no such setting.
pub fn args(agent: &str, level: Level) -> Vec<String> {
    let Some(flags) = row(agent).and_then(|row| row.flags) else { return Vec::new() };
    let index = match level {
        Level::Low => 0,
        Level::Auto => 1,
        Level::High => 2,
    };
    flags[index].iter().map(|flag| (*flag).to_owned()).collect()
}

pub fn supported(agent: &str) -> bool {
    row(agent).is_some_and(|row| row.flags.is_some())
}

/// What the Dev Mode screen shows: the three levels and, per CLI, whether the level reaches it.
pub fn view(level: Level, agents: &[(&str, &str)]) -> Value {
    json!({
        "level": level.id(),
        "options": Level::ALL.map(|option| json!({
            "id": option.id(),
            "label": option.label(),
            "summary": option.summary(),
        })),
        "agents": agents.iter().filter(|(id, _)| row(id).is_some()).map(|(id, label)| json!({
            "id": id,
            "label": label,
            "supported": supported(id),
            "note": row(id).map(|row| row.source),
        })).collect::<Vec<_>>(),
    })
}

// ---- limits ----------------------------------------------------------------------------------------------------

/// What one agent run may use. A run that passes any of these is stopped and shown as a failed step.
#[derive(Clone, Debug)]
pub struct Limits {
    /// The whole answer, read from the CLI's output (the existing `read_capped` cap).
    pub max_response_bytes: u64,
    pub time: Duration,
    /// Assistant turns. Counted from the stream, because Claude Code 2.1.339's `--help` lists no turn flag.
    pub max_turns: u32,
    /// Runaway guard on one tool result's text in the stream. It sits above what the CLI's own tools return (Claude
    /// Code's Read gives up to ~100 KB), so it stops a loop, not a big read. The real cap on each result is
    /// `TOOL_TEXT_CAP`, applied where Tutorio builds the result.
    pub max_tool_output_bytes: usize,
}

/// The most text one Tutorio-owned MCP tool result may carry; longer text is cut with a marker.
pub const TOOL_TEXT_CAP: usize = 65_536;

/// Cuts `text` to at most `cap` bytes on a char boundary and says it was cut and how big it was.
pub fn cap_tool_text(text: &str, cap: usize) -> String {
    if text.len() <= cap {
        return text.to_owned();
    }
    let mut end = cap;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n[Cut: this output was {} bytes; only the first {end} are shown.]", &text[..end], text.len())
}

/// Authoring runs write whole study guides or checked assessments, so they get more time and room.
pub fn limits(authoring: bool) -> Limits {
    Limits {
        max_response_bytes: if authoring { 4_194_304 } else { 524_288 },
        time: Duration::from_secs(if authoring { 900 } else { 130 }),
        max_turns: if authoring { 60 } else { 20 },
        max_tool_output_bytes: if authoring { 1_048_576 } else { 262_144 },
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LimitHit {
    Turns(u32),
    Time(Duration),
    ToolOutput(usize),
}

impl LimitHit {
    /// Shown on the failed step and in the error, so it says what stopped the run and why.
    pub fn reason(&self) -> String {
        match self {
            LimitHit::Turns(max) => format!("Stopped after {max} turns, the most a run may take."),
            LimitHit::Time(time) => format!("Stopped after {} seconds, the time limit for a run.", time.as_secs()),
            LimitHit::ToolOutput(max) => format!("Stopped because a tool returned more than {max} bytes, the cap on one tool output."),
        }
    }
}

/// Watches a stream-json session line by line against the turn and tool-output limits.
pub struct LimitWatch {
    limits: Limits,
    turns: u32,
    /// Claude Code writes one line per content block of a message, so a turn is a new message id, not a new line.
    last_message: Option<String>,
    pub hit: Option<LimitHit>,
}

impl LimitWatch {
    pub fn new(limits: &Limits) -> Self {
        Self { limits: limits.clone(), turns: 0, last_message: None, hit: None }
    }

    /// One complete line of the stream. Lines that are not JSON, or are neither a turn nor a tool result, count for nothing.
    pub fn line(&mut self, line: &str) {
        if self.hit.is_some() {
            return;
        }
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else { return };
        match message["type"].as_str() {
            Some("assistant") => {
                let id = message["message"]["id"].as_str().map(str::to_owned);
                if id.is_none() || id != self.last_message {
                    self.turns += 1;
                }
                self.last_message = id;
                if self.turns > self.limits.max_turns {
                    self.hit = Some(LimitHit::Turns(self.limits.max_turns));
                }
            }
            Some("user") => {
                let largest = message["message"]["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|block| block["type"] == "tool_result")
                    .map(|block| tool_result_bytes(&block["content"]))
                    .max()
                    .unwrap_or(0);
                if largest > self.limits.max_tool_output_bytes {
                    self.hit = Some(LimitHit::ToolOutput(self.limits.max_tool_output_bytes));
                }
            }
            _ => {}
        }
    }
}

/// A tool result's content is a string or a list of text blocks.
fn tool_result_bytes(content: &Value) -> usize {
    match content {
        Value::String(text) => text.len(),
        Value::Array(blocks) => blocks.iter().map(|block| block["text"].as_str().map_or(0, str::len)).sum(),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(agent: &str, level: Level) -> String {
        args(agent, level).join(" ")
    }

    #[test]
    fn claude_levels_map_to_effort_flags_and_auto_adds_nothing() {
        assert_eq!(joined("claude", Level::Low), "--effort low");
        assert_eq!(joined("claude", Level::Auto), "");
        assert_eq!(joined("claude", Level::High), "--effort high");
    }

    #[test]
    fn antigravity_levels_map_to_effort_flags_and_auto_adds_nothing() {
        assert_eq!(joined("antigravity", Level::Low), "--effort low");
        assert_eq!(joined("antigravity", Level::Auto), "");
        assert_eq!(joined("antigravity", Level::High), "--effort high");
        assert!(supported("antigravity"));
    }

    #[test]
    fn codex_and_opencode_have_no_mapped_flag_and_say_why() {
        for agent in ["codex", "opencode"] {
            for level in Level::ALL {
                assert!(args(agent, level).is_empty(), "{agent} {level:?}");
            }
            assert!(!supported(agent));
            assert!(row(agent).unwrap().source.contains("2026-12-08"), "{agent}");
        }
    }

    #[test]
    fn a_cli_with_no_checked_setting_gets_nothing_on_every_level() {
        for agent in ["codex", "opencode", "gemini", "local"] {
            for level in Level::ALL {
                assert!(args(agent, level).is_empty(), "{agent} {level:?}");
            }
            assert!(!supported(agent));
        }
        assert!(supported("claude"));
    }

    #[test]
    fn no_model_id_is_pinned_in_the_table() {
        for row in &TABLE {
            for level in Level::ALL {
                assert!(!joined(row.agent, level).contains("--model"), "{}", row.agent);
            }
        }
    }

    #[test]
    fn the_level_defaults_to_auto_and_round_trips_as_text() {
        assert_eq!(Level::default(), Level::Auto);
        assert_eq!(serde_json::to_string(&Level::High).unwrap(), "\"high\"");
        assert_eq!(serde_json::from_str::<Level>("\"low\"").unwrap(), Level::Low);
        assert!(serde_json::from_str::<Level>("\"max\"").is_err());
    }

    #[test]
    fn the_view_lists_three_levels_and_says_which_clis_they_reach() {
        let view = view(Level::High, &[("claude", "Claude Code"), ("codex", "Codex"), ("local", "Built-in")]);
        assert_eq!(view["level"], "high");
        assert_eq!(view["options"].as_array().unwrap().len(), 3);
        let agents = view["agents"].as_array().unwrap();
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[0]["supported"], true);
        assert_eq!(agents[1]["supported"], false);
    }

    fn assistant() -> &'static str {
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hm"}]}}"#
    }

    #[test]
    fn the_turn_limit_trips_on_the_turn_after_the_maximum() {
        let limits = Limits { max_turns: 3, ..limits(false) };
        let mut watch = LimitWatch::new(&limits);
        for _ in 0..3 {
            watch.line(assistant());
        }
        assert_eq!(watch.hit, None);
        watch.line(assistant());
        assert_eq!(watch.hit, Some(LimitHit::Turns(3)));
        assert!(watch.hit.as_ref().unwrap().reason().contains("3 turns"));
    }

    #[test]
    fn blocks_of_one_message_are_one_turn() {
        let mut watch = LimitWatch::new(&Limits { max_turns: 1, ..limits(false) });
        let block = |id: &str| format!(r#"{{"type":"assistant","message":{{"id":"{id}","content":[]}}}}"#);
        watch.line(&block("m1"));
        watch.line(&block("m1"));
        assert_eq!(watch.hit, None);
        watch.line(&block("m2"));
        assert_eq!(watch.hit, Some(LimitHit::Turns(1)));
    }

    #[test]
    fn the_tool_output_cap_counts_string_and_block_results() {
        let limits = Limits { max_tool_output_bytes: 10, ..limits(false) };
        let result = |content: &str| format!(r#"{{"type":"user","message":{{"content":[{{"type":"tool_result","tool_use_id":"t","content":{content}}}]}}}}"#);
        let mut watch = LimitWatch::new(&limits);
        watch.line(&result(r#""0123456789""#));
        assert_eq!(watch.hit, None);
        watch.line(&result(r#"[{"type":"text","text":"01234"},{"type":"text","text":"567890"}]"#));
        assert_eq!(watch.hit, Some(LimitHit::ToolOutput(10)));
    }

    #[test]
    fn a_big_read_does_not_stop_a_run_but_a_runaway_does() {
        let result = |bytes: usize| {
            format!(r#"{{"type":"user","message":{{"content":[{{"type":"tool_result","tool_use_id":"t","content":"{}"}}]}}}}"#, "a".repeat(bytes))
        };
        for authoring in [false, true] {
            let limits = limits(authoring);
            let mut watch = LimitWatch::new(&limits);
            watch.line(&result(100 * 1024));
            assert_eq!(watch.hit, None, "100 KB read, authoring {authoring}");
            watch.line(&result(limits.max_tool_output_bytes + 1));
            assert_eq!(watch.hit, Some(LimitHit::ToolOutput(limits.max_tool_output_bytes)));
        }
        assert!(limits(true).max_tool_output_bytes > limits(false).max_tool_output_bytes);
    }

    #[test]
    fn tool_text_is_cut_on_a_char_boundary_with_a_marker() {
        assert_eq!(cap_tool_text("short", 10), "short");
        let cut = cap_tool_text(&"é".repeat(10), 5);
        assert!(cut.starts_with("éé\n[Cut: this output was 20 bytes; only the first 4 are shown.]"), "{cut}");
    }

    #[test]
    fn non_json_and_other_lines_count_for_nothing() {
        let mut watch = LimitWatch::new(&Limits { max_turns: 0, ..limits(false) });
        watch.line("not json");
        watch.line(r#"{"type":"system"}"#);
        assert_eq!(watch.hit, None);
    }

    #[test]
    fn authoring_runs_get_more_room_than_plain_ones() {
        let (plain, authoring) = (limits(false), limits(true));
        assert!(authoring.time > plain.time && authoring.max_turns > plain.max_turns);
        assert!(authoring.max_response_bytes > plain.max_response_bytes);
    }
}
