use super::*;
use crate::levels::{self, Level};
use std::time::Instant;

fn configured_agents() -> Vec<String> {
    std::env::var("REDE_LIVE_AGENTS").expect("Set REDE_LIVE_AGENTS to signed-in CLI names")
        .split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).collect()
}

async fn call(agent: &str, prompt: &str) -> Result<String, String> {
    let level = if levels::supported(agent) { Level::Low } else { Level::Auto };
    let start = Instant::now();
    let result = agents::run_with_model(agent, prompt, None, &[], level, None).await;
    println!("agent={agent} model=default effort={} seconds={:.2} {}", level.id(), start.elapsed().as_secs_f64(), if result.is_ok() { "pass" } else { "fail" });
    result.map(|(reply, _)| reply)
}

#[tokio::test]
#[ignore]
async fn live_short_and_cited_chat() {
    let _workspace = tempfile::tempdir().unwrap();
    let passage = crate::rede::Passage { source_id:"live".into(), revision:1, position:0,
        title:"Tiny guide".into(), kind:"guide".into(), section:"Water".into(), text:"Water freezes at zero degrees Celsius at standard pressure.".into() };
    let passages = vec![passage];
    let cited = crate::rede_citations::compose("At what temperature does water freeze?", &[], &passages, true).unwrap();
    for agent in configured_agents() {
        assert!(!call(&agent, "Reply with the word hello.").await.expect("chat failed").trim().is_empty());
        let reply = call(&agent, &cited).await.expect("cited chat failed");
        let checked = crate::rede_citations::check(&reply, &passages);
        assert!(!checked.citations.is_empty(), "citation missing");
    }
}

#[tokio::test]
#[ignore]
async fn live_same_and_two_agent_blind_checks() {
    let _workspace = tempfile::tempdir().unwrap();
    let agents = configured_agents();
    assert!(!agents.is_empty(), "Set REDE_LIVE_AGENTS");
    for checker in std::iter::once(&agents[0]).chain(agents.get(1)) {
        let authored = call(&agents[0], "Write one very short multiple choice question about 2+2, with two choices. Do not include an answer.").await.expect("author failed");
        let prompt = format!("Solve this question independently. Return only the answer. Question: {authored}");
        assert!(!call(checker, &prompt).await.expect("checker failed").trim().is_empty());
    }
}
