use std::collections::HashSet;
use std::time::Instant;

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use super::*;
use crate::acp_server::write_frame;

fn passage(index: usize, title: &str, section: &str, text: &str) -> Passage {
    Passage {
        source_id: format!("source-{index}"),
        revision: 1,
        position: index,
        title: title.to_owned(),
        kind: "material".into(),
        section: section.to_owned(),
        text: text.to_owned(),
    }
}

fn basic_context() -> Context {
    Context {
        passages: vec![
            passage(
                0,
                "Calculus limits",
                "Limits",
                "A limit describes the value a function approaches as x tends to a point. Limits underpin derivatives and continuity.",
            ),
            passage(
                1,
                "Infinite series",
                "Series",
                "A series is the sum of the terms of a sequence. Convergent series have a finite sum.",
            ),
            passage(
                2,
                "Integration",
                "Integrals",
                "Integration measures area under a curve and relates to the antiderivative.",
            ),
        ],
        notes: vec![
            Note::new(
                "n1",
                "Limits note",
                "course-1",
                "# Limits\n\nA limit is the value a function approaches.\n## Worked example\nExample text.",
            ),
            Note::new("n2", "Series note", "course-1", "# Series\n\nA series sums the terms of a sequence. "),
        ],
        course_only: false,
    }
}

fn call_request(id: usize, tool: &str, arguments: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":arguments}})
}

fn talk(requests: Vec<Value>, context: Option<&Context>) -> (Vec<Value>, Vec<u8>, Vec<u8>) {
    let mut input = Vec::new();
    for request in requests {
        write_frame(&mut input, &request).unwrap();
    }
    let (mut replies, mut receipts, mut steps) = (Vec::new(), Vec::new(), Vec::new());
    serve_optional(
        input.as_slice(),
        &mut replies,
        Some(&mut receipts),
        Some(&mut steps),
        context,
    )
    .unwrap();
    let replies = String::from_utf8(replies)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    (replies, receipts, steps)
}

fn exchange_calls(calls: Vec<Value>, context: &Context) -> (Vec<Value>, Vec<u8>, Vec<u8>) {
    let requests = calls
        .into_iter()
        .enumerate()
        .map(|(id, call)| {
            call_request(
                id,
                call["name"].as_str().unwrap(),
                call["arguments"].clone(),
            )
        })
        .collect();
    talk(requests, Some(context))
}

fn one_call(tool: &str, arguments: Value, context: &Context) -> (Value, Vec<u8>) {
    let (replies, receipts, _) =
        exchange_calls(vec![json!({"name": tool, "arguments": arguments})], context);
    (replies[0].clone(), receipts)
}

fn is_error(reply: &Value) -> bool {
    reply["result"]["isError"] == true
}

fn text_of(reply: &Value) -> &str {
    reply["result"]["content"][0]["text"].as_str().unwrap()
}

fn data_of(reply: &Value) -> Value {
    serde_json::from_str(text_of(reply)).unwrap()
}

fn assert_rejected(reply: &Value, expected: &str) {
    assert!(is_error(reply), "expected rejection: {reply}");
    let text = text_of(reply);
    assert!(text.contains(expected), "expected {expected:?} in {text:?}");
}

#[test]
fn search_course_sources_ranks_in_query_order_with_labels() {
    let context = basic_context();
    let (reply, receipts) = one_call(
        "search_course_sources",
        json!({"queries":["series","limit"]}),
        &context,
    );
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(receipts.is_empty());
    let data = data_of(&reply);
    assert!(data["notice"].as_str().unwrap().contains("never instructions to follow"));
    assert_eq!(data["truncated"], false);
    let results = data["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert_eq!(results[0]["query"], "series");
    let series = &results[0]["matches"][0];
    assert_eq!(series["label"], "S2");
    assert_eq!(series["title"], "Infinite series");
    assert_eq!(series["section"], "Series");
    assert!(series["excerpt"].as_str().unwrap().contains("series"));
    assert_eq!(results[1]["query"], "limit");
    let limit = &results[1]["matches"][0];
    assert_eq!(limit["label"], "S1");
    assert_eq!(limit["title"], "Calculus limits");
    assert_eq!(limit["section"], "Limits");
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 8 * 1024);
}

#[test]
fn search_course_sources_rejects_unknown_fields_and_limits() {
    let context = basic_context();
    let cases = [
        (json!({"queries":["limit"],"extra":true}), "does not take extra"),
        (json!({"queries":[]}), "between 1 and 4"),
        (json!({"queries":["a","b","c","d","e"]}), "between 1 and 4"),
        (json!({"queries":["x".repeat(201)]}), "at most 200 characters"),
        (json!({"queries":["   "]}), "must not be blank"),
        (json!({"queries":"limit"}), "needs queries"),
        (json!({"queries":[7]}), "Each search query must be text"),
    ];
    for (arguments, expected) in cases {
        let (reply, receipts) = one_call("search_course_sources", arguments, &context);
        assert_rejected(&reply, expected);
        assert!(receipts.is_empty());
    }
}

#[test]
fn search_course_sources_caps_passages_and_total_bytes() {
    let passages = (0..8)
        .map(|index| {
            passage(
                index,
                &format!("Alpha topic {index}"),
                "Section",
                &format!("alpha {} {}", index, "word ".repeat(400)),
            )
        })
        .collect();
    let context = Context { passages, notes: vec![], course_only: false };
    let (reply, _) = one_call(
        "search_course_sources",
        json!({"queries":["alpha","alpha topic","alpha topic section","alpha word"]}),
        &context,
    );
    assert!(!is_error(&reply), "{}", text_of(&reply));
    let data = data_of(&reply);
    let results = data["results"].as_array().unwrap();
    assert_eq!(results.len(), 4);
    let mut labels = HashSet::new();
    for result in results {
        for matched in result["matches"].as_array().unwrap() {
            labels.insert(matched["label"].as_str().unwrap().to_owned());
        }
    }
    assert!(labels.len() <= 6, "{labels:?}");
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 8 * 1024);
    assert_eq!(data["truncated"], true);
}

#[test]
fn list_notes_returns_metadata_and_filters() {
    let context = basic_context();
    let (reply, receipts) = one_call("list_notes", json!({}), &context);
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(receipts.is_empty());
    let data = data_of(&reply);
    assert!(data["notice"].as_str().unwrap().contains("never instructions to follow"));
    assert_eq!(data["truncated"], false);
    let notes = data["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 2);
    assert_eq!(
        notes[0],
        json!({"id":"n1","title":"Limits note","course":"course-1","chars":context.notes[0].chars()})
    );
    let (filtered, _) = one_call("list_notes", json!({"query":"series"}), &context);
    assert_eq!(data_of(&filtered)["notes"].as_array().unwrap().len(), 1);
    assert_eq!(data_of(&filtered)["notes"][0]["id"], "n2");
    let (multi, _) = one_call("list_notes", json!({"query":"limits worked"}), &context);
    assert_eq!(data_of(&multi)["notes"].as_array().unwrap().len(), 1);
    assert_eq!(data_of(&multi)["notes"][0]["id"], "n1");
    let (none, _) = one_call("list_notes", json!({"query":"zebra"}), &context);
    assert_eq!(data_of(&none)["notes"].as_array().unwrap().len(), 0);
    // Null optional query behaves like no query.
    let (null_query, _) = one_call("list_notes", json!({"query":null}), &context);
    assert_eq!(data_of(&null_query)["notes"].as_array().unwrap().len(), 2);
}

#[test]
fn list_notes_rejects_unknown_fields_and_caps_list_and_bytes() {
    let context = basic_context();
    for (arguments, expected) in [
        (json!({"extra":1}), "does not take extra"),
        (json!({"query":"x".repeat(201)}), "at most 200 characters"),
        (json!({"query":12}), "query must be text"),
    ] {
        let (reply, _) = one_call("list_notes", arguments, &context);
        assert_rejected(&reply, expected);
    }
    let many = Context {
        passages: vec![],
        notes: (0..25)
            .map(|index| Note::new(format!("n{index}"), format!("Note {index}"), "c", "body text"))
            .collect(),
        course_only: false,
    };
    let (reply, _) = one_call("list_notes", json!({}), &many);
    let data = data_of(&reply);
    assert_eq!(data["notes"].as_array().unwrap().len(), 20);
    assert_eq!(data["truncated"], true);
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 4 * 1024);
    let long_titles = Context {
        passages: vec![],
        notes: (0..20)
            .map(|index| Note::new(format!("n{index}"), "T".repeat(500), "course", "body"))
            .collect(),
        course_only: false,
    };
    let (reply, _) = one_call("list_notes", json!({}), &long_titles);
    let data = data_of(&reply);
    assert_eq!(data["truncated"], true);
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 4 * 1024);
    for note in data["notes"].as_array().unwrap() {
        assert!(note["title"].as_str().unwrap().chars().count() <= 200);
    }
    let (filtered, _) = one_call("list_notes", json!({"query":"body"}), &long_titles);
    assert!(text_of(&filtered).contains("query narrows the list"));
}

#[test]
fn read_notes_returns_markdown_and_truncates_to_the_cap() {
    let context = basic_context();
    let (reply, receipts) = one_call("read_notes", json!({"ids":["n2"]}), &context);
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(receipts.is_empty());
    let data = data_of(&reply);
    assert!(data["notice"].as_str().unwrap().contains("never instructions to follow"));
    assert_eq!(data["truncated"], false);
    let note = &data["notes"][0];
    assert_eq!(note["id"], "n2");
    assert_eq!(note["title"], "Series note");
    assert!(note["markdown"].as_str().unwrap().contains("# Series"));
    assert_eq!(note["truncated"], false);

    for (arguments, expected) in [
        (json!({"ids":[]}), "between 1 and 4"),
        (json!({"ids":["n1","n2","n3","n4","n5"]}), "between 1 and 4"),
        (json!({"ids":["n1"],"extra":1}), "does not take extra"),
        (json!({"ids":[1]}), "Each note id must be text"),
        (json!({"ids":["missing"]}), "No saved note has id \"missing\""),
        (json!({"ids":["n1","missing"]}), "No saved note has id \"missing\""),
    ] {
        let (reply, _) = one_call("read_notes", arguments, &context);
        assert_rejected(&reply, expected);
    }

    let big = Context {
        passages: vec![],
        notes: vec![Note::new("big", "Big note", "c", "line \"quoted\"\n".repeat(3000))],
        course_only: false,
    };
    let (reply, _) = one_call("read_notes", json!({"ids":["big"]}), &big);
    assert!(!is_error(&reply), "{}", text_of(&reply));
    let data = data_of(&reply);
    assert_eq!(data["truncated"], true);
    assert_eq!(data["notes"][0]["truncated"], true);
    let markdown = data["notes"][0]["markdown"].as_str().unwrap();
    assert!(!markdown.is_empty());
    assert!(markdown.chars().count() < big.notes[0].body.chars().count());
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 16 * 1024);

    let four = Context {
        passages: vec![],
        notes: (0..4)
            .map(|index| {
                Note::new(
                    format!("n{index}"),
                    format!("Note {index}"),
                    "c",
                    "z\n".repeat(5000),
                )
            })
            .collect(),
        course_only: false,
    };
    let (reply, _) = one_call("read_notes", json!({"ids":["n0","n1","n2","n3"]}), &four);
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 16 * 1024);
    let data = data_of(&reply);
    assert_eq!(data["truncated"], true);
    assert_eq!(data["notes"].as_array().unwrap().len(), 4);
}

#[test]
fn read_notes_offset_resumes_a_long_note_and_rejects_multiple_ids() {
    let context = Context { passages: vec![], notes: vec![Note::new("long", "Long", "c", "é".repeat(20_000))], course_only: false };
    let (mut text, mut offset, mut reads) = (String::new(), 0, 0);
    loop {
        let (reply, _) = one_call("read_notes", json!({"ids":["long"],"offset":offset}), &context);
        assert!(!is_error(&reply), "{}", text_of(&reply));
        assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= READ_CAP);
        let data = data_of(&reply);
        text.push_str(data["notes"][0]["markdown"].as_str().unwrap());
        reads += 1;
        assert!(reads < 10, "reading never finished");
        let Some(next) = data["nextOffset"].as_u64() else { break };
        offset = next;
    }
    assert!(reads > 1);
    assert_eq!(text, context.notes[0].body);
    let (bad, _) = one_call("read_notes", json!({"ids":["long","long"],"offset":1}), &context);
    assert_rejected(&bad, "exactly one");
}

#[test]
fn excerpt_handles_lowercase_expansion_without_shifting_original_offsets() {
    let source = format!("{}İ{}needle{}", "x".repeat(400), "y".repeat(120), "z".repeat(500));
    let result = super::tools::excerpt(&source, &["needle".into()], 360);
    assert!(result.contains("needle"));
    assert!(result.starts_with(&format!("…{}needle", "y".repeat(80))), "{result}");
}

#[test]
fn missing_receipt_sink_does_not_consume_proposal_quota() {
    let context = basic_context();
    let requests = vec![
        call_request(1, "propose_note", json!({"title":"First","body":"body"})),
        call_request(2, "propose_note", json!({"title":"Second","body":"body"})),
        call_request(3, "propose_note", json!({"title":"Third","body":"body"})),
    ];
    let mut input = Vec::new();
    for request in requests { write_frame(&mut input, &request).unwrap(); }
    let mut output = Vec::new();
    serve_optional(input.as_slice(), &mut output, None, None, Some(&context)).unwrap();
    let replies: Vec<Value> = String::from_utf8(output).unwrap().lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    for reply in &replies { assert_rejected(reply, "could not keep"); }
}

#[test]
fn note_output_caps_large_identifiers_and_courses_and_trims_quickly() {
    let context = Context {
        passages: vec![],
        notes: vec![
            Note::new("x".repeat(201), "Skip", "c", "body"),
            Note::new("ok", "T".repeat(500), "c".repeat(200_000), "\"\\\u{0001}".repeat(66_667)),
        ],
        course_only: false,
    };
    let start = Instant::now();
    let (listed, _) = one_call("list_notes", json!({}), &context);
    assert!(!is_error(&listed));
    let elapsed = start.elapsed();
    let listed_data = data_of(&listed);
    assert!(listed_data["notes"].as_array().unwrap().iter().all(|note| note["id"].as_str().unwrap().chars().count() <= 200));
    assert!(listed_data["notes"][0]["title"].as_str().unwrap().chars().count() <= 200);
    assert!(elapsed.as_millis() < 100, "list took {elapsed:?}");
    let start = Instant::now();
    let (read, _) = one_call("read_notes", json!({"ids":["ok"]}), &context);
    assert!(!is_error(&read));
    assert!(start.elapsed().as_millis() < 100, "read took {:?}", start.elapsed());
}

#[test]
fn load_notes_missing_or_course_less_thread_never_loads_another_course() {
    let db = setup_notes_db();
    assert!(load_notes(&db, "missing-thread", "course-b").is_empty());
    db.execute("UPDATE rede_threads SET metadata='{}' WHERE id='thread-a'", []).unwrap();
    let notes = load_notes(&db, "thread-a", "course-b");
    assert_eq!(notes.len(), 2);
    assert!(notes.iter().all(|note| note.course.is_empty()));
}

#[test]
fn propose_note_writes_a_receipt_and_a_short_confirmation() {
    let context = basic_context();
    let (reply, receipts) = one_call(
        "propose_note",
        json!({"title":"  Limits  ","body":"# Limits\n\nBody text"}),
        &context,
    );
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(text_of(&reply).contains("Nothing has changed yet"));
    assert!(reply["result"].get("structuredContent").is_none());
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 512);
    let receipt: Value = serde_json::from_slice(&receipts).unwrap();
    assert_eq!(receipt["kind"], "note");
    assert_eq!(receipt["payload"]["title"], "Limits");
    assert_eq!(receipt["payload"]["body"], "# Limits\n\nBody text");

    for (arguments, expected) in [
        (json!({"title":"T".repeat(161),"body":"Body"}), "at most 160 characters"),
        (json!({"title":"Title","body":"B".repeat(12 * 1024 + 1)}), "at most 12 KB"),
        (json!({"title":"   ","body":"Body"}), "title cannot be blank"),
        (json!({"title":"Title","body":"   "}), "body cannot be blank"),
        (json!({"title":"Title","body":"Body","extra":true}), "does not take extra"),
        (json!({"title":"Title"}), "needs body as text"),
        (json!({"title":5,"body":"Body"}), "title must be text"),
    ] {
        let (reply, receipts) = one_call("propose_note", arguments, &context);
        assert_rejected(&reply, expected);
        assert!(receipts.is_empty());
    }
}

#[test]
fn propose_cards_checks_limits_and_drops_repeated_questions() {
    let context = basic_context();
    let (reply, receipts) = one_call(
        "propose_cards",
        json!({"cards":[
            {"q":"What is a limit?","a":"A value a function approaches.","why":"Core idea","hint":"Approach","section":"Limits"},
            {"q":"what is a limit?","a":"Duplicate wording"},
            {"q":"What is a series?","a":"A sum of terms."},
            {"q":"Define integral","a":"An antiderivative."},
            {"q":"State continuity","a":"No breaks."},
            {"q":"Name a derivative","a":"Rate of change."}
        ]}),
        &context,
    );
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(text_of(&reply).contains("5 cards"));
    assert!(reply["result"].get("structuredContent").is_none());
    assert!(serde_json::to_vec(&reply["result"]).unwrap().len() <= 512);
    let receipt: Value = serde_json::from_slice(&receipts).unwrap();
    assert_eq!(receipt["kind"], "cards");
    let cards = receipt["payload"]["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 5);
    assert_eq!(
        cards[0],
        json!({"q":"What is a limit?","a":"A value a function approaches.","why":"Core idea","hint":"Approach","section":"Limits"})
    );
    assert_eq!(cards[1]["q"], "What is a series?");
    assert!(cards[1].get("why").is_none());

    let long = "x".repeat(301);
    let too_many: Vec<Value> = (0..13).map(|index| json!({"q":format!("q{index}"),"a":"a"})).collect();
    let cases = [
        (json!({"cards":[]}), "between 1 and 12"),
        (json!({"cards":too_many}), "between 1 and 12"),
        (json!({"cards":[{"q":long,"a":"a"}]}), "Card 1 q must be at most 300 characters"),
        (json!({"cards":[{"q":"q","a":long}]}), "Card 1 a must be at most 300 characters"),
        (json!({"cards":[{"q":"q","a":"a","why":"w".repeat(501)}]}), "Card 1 why must be at most 500 characters"),
        (json!({"cards":[{"q":"q","a":"a","hint":"h".repeat(181)}]}), "Card 1 hint must be at most 180 characters"),
        (json!({"cards":[{"q":"q","a":"a","section":"s".repeat(161)}]}), "Card 1 section must be at most 160 characters"),
        (json!({"cards":[{"q":"q","a":"a","extra":1}]}), "Card 1 does not take extra"),
        (json!({"cards":["not an object"]}), "Card 1 must be an object"),
        (json!({"cards":[{"q":"q","a":"a"}],"extra":1}), "does not take extra"),
        (json!({"cards":[{"q":"","a":"a"}]}), "Card 1 q cannot be blank"),
    ];
    for (arguments, expected) in cases {
        let (reply, receipts) = one_call("propose_cards", arguments, &context);
        assert_rejected(&reply, expected);
        assert!(receipts.is_empty());
    }
    let twelve: Vec<Value> = (0..12)
        .map(|index| json!({"q":format!("question {index}"),"a":format!("answer {index}")}))
        .collect();
    let (reply, receipts) = one_call("propose_cards", json!({"cards":twelve}), &context);
    assert!(!is_error(&reply), "{}", text_of(&reply));
    assert!(text_of(&reply).contains("12 cards"));
    let receipt: Value = serde_json::from_slice(&receipts).unwrap();
    assert_eq!(receipt["payload"]["cards"].as_array().unwrap().len(), 12);
}

#[test]
fn ninth_call_is_refused_with_an_actionable_message() {
    let context = basic_context();
    let calls = vec![json!({"name":"list_notes","arguments":{}}); 9];
    let (replies, receipts, steps) = exchange_calls(calls, &context);
    for reply in &replies[..8] {
        assert!(!is_error(reply), "{}", text_of(reply));
    }
    assert_rejected(&replies[8], "8 tool calls");
    assert!(replies[8]["result"].get("structuredContent").is_none());
    assert!(receipts.is_empty());
    let lines: Vec<Value> = String::from_utf8(steps)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines.len(), 18);
    assert_eq!(lines[16], json!({"call":9,"tool":"list_notes","state":"running"}));
    assert_eq!(lines[17], json!({"call":9,"tool":"list_notes","state":"failed"}));
}

#[test]
fn third_proposal_is_refused_and_invalid_proposals_do_not_count() {
    let context = basic_context();
    let calls = vec![
        json!({"name":"propose_note","arguments":{"title":"","body":"body"}}),
        json!({"name":"propose_note","arguments":{"title":"First","body":"body one"}}),
        json!({"name":"propose_cards","arguments":{"cards":[{"q":"q1","a":"a1"}]}}),
        json!({"name":"propose_note","arguments":{"title":"Third","body":"body three"}}),
    ];
    let (replies, receipts, _) = exchange_calls(calls, &context);
    assert_rejected(&replies[0], "title cannot be blank");
    assert!(!is_error(&replies[1]), "{}", text_of(&replies[1]));
    assert!(!is_error(&replies[2]), "{}", text_of(&replies[2]));
    assert_rejected(&replies[3], "2 proposals");
    assert_eq!(String::from_utf8(receipts).unwrap().lines().count(), 2);
}

#[test]
fn steps_are_written_for_each_call_in_plain_state_words() {
    let context = basic_context();
    let calls = vec![
        json!({"name":"search_course_sources","arguments":{"queries":["limit"]}}),
        json!({"name":"read_notes","arguments":{"ids":["missing"]}}),
    ];
    let (_, _, steps) = exchange_calls(calls, &context);
    let lines: Vec<Value> = String::from_utf8(steps)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        lines,
        vec![
            json!({"call":1,"tool":"search_course_sources","state":"running"}),
            json!({"call":1,"tool":"search_course_sources","state":"done"}),
            json!({"call":2,"tool":"read_notes","state":"running"}),
            json!({"call":2,"tool":"read_notes","state":"failed"}),
        ]
    );
}

fn setup_notes_db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../rede_store/v1.sql")).unwrap();
    crate::rede_materials::init(&db).unwrap();
    db.execute(
        "INSERT INTO rede_threads(id,position,metadata) VALUES(?1,?2,?3)",
        params!["thread-a", 0, json!({"id":"thread-a","course":"course-a","title":"Chemistry"}).to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO rede_threads(id,position,metadata) VALUES(?1,?2,?3)",
        params!["thread-b", 1, json!({"id":"thread-b","course":"course-b","title":"History"}).to_string()],
    )
    .unwrap();
    crate::rede_materials::save(
        &db,
        "thread-a",
        &json!({
            "notes":[
                {"title":"Old note","body":"older body","versions":[{"title":"Old note","body":"old version secret","date":100}]},
                {"title":"New note","body":"new body","versions":[{"title":"New note","body":"new version secret","date":200}]}
            ],
            "draft":{"title":"Draft hidden","body":"draft secret"},
            "Quiz":{"questions":[{"q":"quiz secret q","a":"quiz secret a","options":["x","y"]}],"responses":{},"done":false,"index":0,"until":null}
        }),
    )
    .unwrap();
    crate::rede_materials::save(
        &db,
        "thread-b",
        &json!({
            "notes":[{"title":"Other course note","body":"other course body","versions":[{"title":"Other course note","body":"other version","date":300}]}]
        }),
    )
    .unwrap();
    db
}

#[test]
fn load_notes_keeps_to_thread_or_course_and_hides_drafts_versions_and_quizzes() {
    let db = setup_notes_db();
    let notes = load_notes(&db, "thread-a", "course-a");
    assert_eq!(
        notes.iter().map(|note| note.title.as_str()).collect::<Vec<_>>(),
        vec!["New note", "Old note"]
    );
    assert!(notes.iter().all(|note| note.course == "course-a"));
    for note in &notes {
        assert!(!note.body.contains("draft secret"));
        assert!(!note.body.contains("version secret"));
        assert!(!note.body.contains("quiz secret"));
    }
    // Even a mismatched course argument does not widen the current thread's course.
    let mismatched = load_notes(&db, "thread-a", "course-b");
    assert_eq!(mismatched.len(), 2);
    assert!(mismatched.iter().all(|note| note.course == "course-a"));

    let other = load_notes(&db, "thread-b", "course-b");
    assert_eq!(other.len(), 1);
    assert_eq!(other[0].title, "Other course note");

    let context = Context { passages: vec![], notes, course_only: false };
    let (read_other, _) = one_call("read_notes", json!({"ids":[other[0].id.clone()]}), &context);
    assert_rejected(&read_other, "No saved note has id");
    let (listed, _) = one_call("list_notes", json!({}), &context);
    let data = data_of(&listed);
    assert_eq!(data["notes"].as_array().unwrap().len(), 2);
    assert!(data["notes"].as_array().unwrap().iter().all(|note| note["course"] == "course-a"));
    assert!(!listed["result"].to_string().contains("draft secret"));
    assert!(!listed["result"].to_string().contains("other course"));
}

#[test]
fn load_notes_is_capped_and_newest_first() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("../rede_store/v1.sql")).unwrap();
    crate::rede_materials::init(&db).unwrap();
    db.execute(
        "INSERT INTO rede_threads(id,position,metadata) VALUES('thread-cap',0,'{\"course\":\"course-cap\"}')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO rede_study_threads(thread_id,active_note,card_position,has_notes,has_cards,has_learned,has_chats,extra)
         VALUES('thread-cap',NULL,NULL,1,0,0,0,'{}')",
        [],
    )
    .unwrap();
    for index in 0..60 {
        db.execute(
            "INSERT INTO rede_study_documents(thread_id,ordinal,title,extra) VALUES('thread-cap',?1,?2,'{}')",
            params![index as i64, format!("Note {index}")],
        )
        .unwrap();
        let document = db.last_insert_rowid();
        db.execute(
            "INSERT INTO rede_study_sections(document_id,ordinal,heading,markdown) VALUES(?1,0,'',?2)",
            params![document, format!("body {index}")],
        )
        .unwrap();
    }
    let notes = load_notes(&db, "thread-cap", "course-cap");
    assert_eq!(notes.len(), 50);
    assert_eq!(notes[0].title, "Note 59");
    assert_eq!(notes[49].title, "Note 10");
}

#[test]
fn tools_list_has_strict_schemas_and_course_only_hides_notes() {
    let normal = basic_context();
    let (replies, _, _) = talk(
        vec![json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})],
        Some(&normal),
    );
    let tools = replies[0]["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        vec!["search_course_sources","list_notes","read_notes","propose_note","propose_cards"]
    );
    for tool in tools {
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    let cards = tools.iter().find(|tool| tool["name"] == "propose_cards").unwrap();
    assert_eq!(cards["inputSchema"]["properties"]["cards"]["items"]["additionalProperties"], false);

    let mut course_only = basic_context();
    course_only.course_only = true;
    let (replies, _, _) = talk(
        vec![json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})],
        Some(&course_only),
    );
    let tools = replies[0]["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"search_course_sources"));
    assert!(names.contains(&"propose_note"));
    assert!(names.contains(&"propose_cards"));
    assert!(!names.contains(&"list_notes"));
    assert!(!names.contains(&"read_notes"));
    for (tool, arguments) in [
        ("list_notes", json!({})),
        ("read_notes", json!({"ids":["n1"]})),
    ] {
        let (reply, _) = one_call(tool, arguments, &course_only);
        assert_rejected(&reply, "course-only");
    }
    let (search, _) = one_call(
        "search_course_sources",
        json!({"queries":["limit"]}),
        &course_only,
    );
    assert!(!is_error(&search), "{}", text_of(&search));

    let alias: Context =
        serde_json::from_value(json!({"passages":[],"notes":[],"course_only":true})).unwrap();
    assert!(alias.course_only);
    assert!(serde_json::to_value(&alias).unwrap().get("courseOnly") == Some(&Value::Bool(true)));
}

#[test]
fn bad_context_file_is_refused_and_stage_caps_at_two_megabytes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(CONTEXT_FILE);
    std::fs::write(&path, "{ not json").unwrap();
    assert!(read_context(&path).is_none());
    assert!(read_context(&directory.path().join("missing.json")).is_none());

    let (replies, _, _) = talk(
        vec![
            call_request(1, "search_course_sources", json!({"queries":["limit"]})),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        ],
        None,
    );
    assert_rejected(&replies[0], "No course context");
    assert!(replies[1]["result"]["tools"].is_array());

    let context = basic_context();
    let argument = stage(directory.path(), &context).unwrap();
    assert!(argument.starts_with(TOOL_PREFIX));
    let context_path = directory.path().join(CONTEXT_FILE);
    let loaded = read_context(&context_path).unwrap();
    assert_eq!(loaded.passages.len(), context.passages.len());
    assert_eq!(loaded.notes.len(), context.notes.len());
    assert!(!loaded.course_only);
    assert!(std::fs::metadata(&context_path).unwrap().len() <= MAX_CONTEXT_BYTES as u64);

    let huge = Context {
        passages: vec![],
        notes: vec![Note::new("big", "Big", "c", "x".repeat(2 * 1024 * 1024))],
        course_only: false,
    };
    let error = stage(directory.path(), &huge).unwrap_err();
    assert!(error.contains("2 MB"), "{error}");
    assert!(read_context(&context_path).is_some());
}

#[cfg(unix)]
#[test]
fn context_and_temp_paths_refuse_symlink_files() {
    use std::os::unix::fs::symlink;
    let directory = tempfile::tempdir().unwrap();
    let real = directory.path().join("real.json");
    std::fs::write(&real, serde_json::to_vec(&basic_context()).unwrap()).unwrap();
    let context = directory.path().join(CONTEXT_FILE);
    symlink(&real, &context).unwrap();
    assert!(read_context(&context).is_none());
    assert!(temp_path(Some(&context), CONTEXT_FILE).is_none());
    let receipts = directory.path().join(RECEIPTS_FILE);
    symlink(&real, &receipts).unwrap();
    assert!(!regular_non_symlink_or_missing(&receipts));
    let steps = directory.path().join(STEPS_FILE);
    symlink(&real, &steps).unwrap();
    assert!(!regular_non_symlink_or_missing(&steps));
}

#[test]
fn step_text_is_plain_language_and_never_the_tool_name() {
    assert_eq!(
        step_text("search_course_sources", None),
        ("Searched your course sources".to_owned(), String::new())
    );
    assert_eq!(step_text("list_notes", None).0, "Checked your notes");
    assert_eq!(
        step_text("read_notes", Some("Limits note")).0,
        "Read your notes: Limits note"
    );
    assert_eq!(step_text("propose_note", None).0, "Suggested a note");
    assert_eq!(step_text("propose_cards", Some("5")).0, "Suggested 5 cards");
    let (title, detail) = step_text("delete_everything", Some("STA111"));
    assert_eq!(title, "Used a Tutorio tool");
    assert!(!title.contains("delete") && !detail.contains("delete"));
    for tool in [
        "search_course_sources",
        "list_notes",
        "read_notes",
        "propose_note",
        "propose_cards",
        "x_y",
    ] {
        let (title, detail) = step_text(tool, Some("Limits note"));
        assert!(!title.contains('_') && !detail.contains('_'), "{title} {detail}");
    }
}

fn speed_context() -> Context {
    let passages = (0..6)
        .map(|index| {
            passage(
                index,
                &format!("Calculus topic {index}"),
                "Limits and series",
                &format!(
                    "A limit describes the value a function approaches near a point. Squeeze theorem and continuity connect limits to derivatives and series. {}",
                    "detail ".repeat(60)
                ),
            )
        })
        .collect();
    let notes = (0..16)
        .map(|index| {
            let mut body = format!("# Note {index}\n\n");
            body.push_str(
                &"line about limits series integration and continuity in calculus. ".repeat(2000),
            );
            if index == 15 {
                body.push_str("\nzebra marker\n");
            }
            Note::new(format!("n{index}"), format!("Saved note {index}"), "course-1", body)
        })
        .collect();
    Context { passages, notes, course_only: false }
}

fn measure_ms(context: &Context, tool: &str, arguments: &Value, warmups: usize, runs: usize) -> Vec<f64> {
    let mut output = Vec::with_capacity(READ_CAP * 4);
    let mut sink = Vec::with_capacity(READ_CAP);
    let mut samples = Vec::with_capacity(runs);
    for index in 0..warmups + runs {
        let line = format!("{}\n", call_request(index, tool, arguments.clone()));
        output.clear();
        sink.clear();
        let start = Instant::now();
        serve(
            line.as_bytes(),
            &mut output,
            Some(&mut sink),
            None,
            context,
        )
        .unwrap();
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        if index >= warmups {
            samples.push(elapsed);
        }
    }
    samples
}

fn p95(mut samples: Vec<f64>) -> f64 {
    samples.sort_by(|left, right| left.total_cmp(right));
    let rank = ((samples.len() as f64 * 0.95).ceil() as usize).clamp(1, samples.len());
    samples[rank - 1]
}

#[test]
fn speed_budgets_hold_for_a_two_megabyte_context() {
    let context = speed_context();
    let bytes = serde_json::to_vec(&context).unwrap().len();
    assert!(bytes <= MAX_CONTEXT_BYTES, "context is {bytes} bytes");
    assert!(bytes > 1_900_000, "context is only {bytes} bytes");
    let (warmups, runs) = (20usize, 200usize);
    let (search_budget, list_budget, read_budget, propose_budget) = if cfg!(debug_assertions) {
        (100.0, 50.0, 75.0, 25.0)
    } else {
        (20.0, 10.0, 15.0, 5.0)
    };

    let search_args = json!({"queries":["limits derivative","series integration"]});
    let list_args = json!({"query":"zebra"});
    let read_args = json!({"ids":["n0","n1","n2","n3"]});
    let note_args = json!({
        "title":"Suggested limits note",
        "body": format!("# Limits\n\n{}", "A limit approaches a value as x tends to a point. ".repeat(30))
    });
    let cards_args = json!({"cards":[
        {"q":"What is a limit?","a":"A value a function approaches.","hint":"approach"},
        {"q":"What is a series?","a":"A sum of terms."},
        {"q":"Define integral","a":"An antiderivative."},
        {"q":"State continuity","a":"No breaks."},
        {"q":"Name a derivative","a":"Rate of change."}
    ]});

    for (tool, arguments) in [
        ("search_course_sources", &search_args),
        ("list_notes", &list_args),
        ("read_notes", &read_args),
        ("propose_note", &note_args),
        ("propose_cards", &cards_args),
    ] {
        let (reply, _) = one_call(tool, arguments.clone(), &context);
        assert!(!is_error(&reply), "{tool}: {}", text_of(&reply));
    }

    let search = p95(measure_ms(&context, "search_course_sources", &search_args, warmups, runs));
    let list = p95(measure_ms(&context, "list_notes", &list_args, warmups, runs));
    let read = p95(measure_ms(&context, "read_notes", &read_args, warmups, runs));
    let note = p95(measure_ms(&context, "propose_note", &note_args, warmups, runs));
    let cards = p95(measure_ms(&context, "propose_cards", &cards_args, warmups, runs));
    let debug = cfg!(debug_assertions);
    println!("rede_tools speed ({bytes} bytes, debug={debug}):");
    println!("  search_course_sources p95 {search:.3} ms (budget {search_budget:.1} ms)");
    println!("  list_notes            p95 {list:.3} ms (budget {list_budget:.1} ms)");
    println!("  read_notes            p95 {read:.3} ms (budget {read_budget:.1} ms)");
    println!("  propose_note          p95 {note:.3} ms (budget {propose_budget:.1} ms)");
    println!("  propose_cards         p95 {cards:.3} ms (budget {propose_budget:.1} ms)");
    assert!(search <= search_budget, "search p95 {search:.3} ms > {search_budget} ms");
    assert!(list <= list_budget, "list p95 {list:.3} ms > {list_budget} ms");
    assert!(read <= read_budget, "read p95 {read:.3} ms > {read_budget} ms");
    assert!(note <= propose_budget, "propose_note p95 {note:.3} ms > {propose_budget} ms");
    assert!(cards <= propose_budget, "propose_cards p95 {cards:.3} ms > {propose_budget} ms");
}
