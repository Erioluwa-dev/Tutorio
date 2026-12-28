use super::*;
use crate::levels::{self, Level};
use std::time::Instant;

fn configured_agents() -> Vec<String> {
    std::env::var("REDE_LIVE_AGENTS").expect("Set REDE_LIVE_AGENTS to signed-in CLI names")
        .split(',').map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).collect()
}

async fn call(agent: &str, prompt: &str, valid: impl FnOnce(&str) -> bool) -> String {
    let level = if levels::supported(agent) { Level::Low } else { Level::Auto };
    let start = Instant::now();
    let result = agents::run_with_model(agent, prompt, None, &[], level, None).await;
    let passed = result.as_ref().is_ok_and(|(reply, _)| valid(reply));
    println!("agent={agent} model=default effort={} seconds={:.2} {}", level.id(), start.elapsed().as_secs_f64(), if passed { "pass" } else { "fail" });
    assert!(passed, "live request failed validation for {agent}: {:?}", result.map(|(reply, _)| reply));
    result.unwrap().0
}

#[tokio::test]
#[ignore]
async fn live_short_and_cited_chat() {
    let _workspace = tempfile::tempdir().unwrap();
    let passage = crate::rede::Passage { source_id:"live".into(), revision:1, position:0,
        title:"Tiny guide".into(), kind:"guide".into(), section:"Water".into(), text:"Water freezes at zero degrees Celsius at standard pressure.".into() };
    let passages = vec![passage];
    let cited = crate::rede_citations::compose("At what temperature does water freeze?", &[], &passages, true).unwrap();
    let agents = configured_agents();
    assert!(!agents.is_empty(), "Set REDE_LIVE_AGENTS");
    for agent in agents {
        call(&agent, "Reply with the word hello.", |reply| reply.to_lowercase().contains("hello")).await;
        call(&agent, &cited, |reply| !crate::rede_citations::check(reply, &passages).citations.is_empty()).await;
    }
}

#[tokio::test]
#[ignore]
async fn live_same_and_two_agent_blind_checks() {
    let _workspace = tempfile::tempdir().unwrap();
    let agents = configured_agents();
    assert!(agents.len() >= 2 && agents[0] != agents[1], "Set REDE_LIVE_AGENTS to two distinct agents");
    for checker in [&agents[0], &agents[1]] {
        call(&agents[0], "What is 2 + 2? Reply with only the digit.", |reply| reply.trim() == "4").await;
        call(checker, "Solve independently. What is 2 + 2? Reply with only the digit.", |reply| reply.trim() == "4").await;
    }
}
