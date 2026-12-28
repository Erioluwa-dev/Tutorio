//! Eligibility is per role. One CLI can author and then solve in a fresh session.
pub const LEAD_CAPABLE: [&str; 4] = ["claude", "codex", "antigravity", "opencode"];

pub fn defaults(available: impl Fn(&str) -> bool) -> (String, Option<String>) {
    let mut installed = LEAD_CAPABLE.into_iter().filter(|id| available(id));
    match installed.next() {
        Some(lead) => (lead.into(), Some(installed.next().unwrap_or(lead).into())),
        None => ("claude".into(), Some("local".into())),
    }
}

pub fn validate_role_pair(
    lead: &str,
    checker: Option<&str>,
    lead_enabled: bool,
    checker_allowed: bool,
) -> Result<(), String> {
    if !LEAD_CAPABLE.contains(&lead) || !lead_enabled {
        return Err(
            "Choose an available lead tutor (Claude Code, Codex, OpenCode, or Antigravity) whose unattended mode Tutorio can enforce.".into(),
        );
    }
    if checker.is_some() && !checker_allowed {
        return Err(
            "Choose an available checker tutor whose unattended mode Tutorio can enforce.".into(),
        );
    }
    Ok(())
}

pub fn reviewer(checker: Option<&str>) -> Result<&str, String> {
    checker
        .filter(|id| *id != "local" && !id.is_empty())
        .ok_or_else(|| {
            "Choose a checker in Council. Your lead tutor can also check work in a fresh session."
                .into()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_installed_tutor_can_cover_both_roles() {
        for agent in LEAD_CAPABLE {
            let (lead, checker) = defaults(|id| id == agent);
            assert_eq!(lead, agent);
            assert_eq!(reviewer(checker.as_deref()).unwrap(), agent);
            assert!(validate_role_pair(&lead, checker.as_deref(), true, true).is_ok());
            assert!(validate_role_pair(&lead, checker.as_deref(), true, false).is_err());
            assert!(validate_role_pair(&lead, checker.as_deref(), false, true).is_err());
        }
    }

    #[test]
    fn two_installed_tutors_default_to_separate_roles() {
        assert_eq!(defaults(|_| true), ("claude".into(), Some("codex".into())));
        assert!(validate_role_pair("codex", Some("antigravity"), true, true).is_ok());
        assert_eq!(reviewer(Some("peer:external")).unwrap(), "peer:external");
    }

    #[test]
    fn pilot_and_disabled_checker_cannot_verify_custom_work() {
        assert_eq!(defaults(|_| false).1.as_deref(), Some("local"));
        for checker in [None, Some("local")] {
            assert!(validate_role_pair("claude", checker, true, true).is_ok());
            assert!(reviewer(checker).is_err());
        }
        for lead in ["local", "gemini"] {
            assert!(validate_role_pair(lead, Some(lead), true, true).is_err());
        }
    }
}
