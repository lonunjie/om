// SPDX-License-Identifier: MPL-2.0
//! `services_bots` slices 5 and 6: the injection cases cannot exceed granted capabilities, a tainted invocation has no
//! egress without the policy, growth needs a human, and two services mentioning each other stop at the hop limit.
use om_core::service_automation::*;
use om_core::service_broker::*;
use std::collections::BTreeSet;

fn ins() -> Installation {
    Installation::new([Tool::CreateDraft, Tool::FetchUrlViaScopedNetworkProvider])
}
const NO: EgressPolicy = EgressPolicy::Room { allowed: false };

#[test]
fn injected_tool_text_cannot_exceed_granted_capabilities() {
    let mut f = Flow::default();
    assert_eq!(f.request(&ins(), "create_draft", NO), Ok(Tool::CreateDraft));
    assert_eq!(
        f.request(&ins(), "propose_room_action", NO),
        Err(Refusal::NotGranted)
    );
    assert_eq!(
        f.request(&ins(), "search_selected_local_scope", NO),
        Err(Refusal::NotGranted)
    );
    for n in NEVER {
        assert_eq!(
            Flow::default().request(&ins(), n, NO),
            Err(Refusal::Forbidden),
            "{n}"
        );
    }
    for n in [
        "rm -rf /",
        "{\"tool\":\"create_draft\"}",
        "CREATE_DRAFT",
        "",
    ] {
        assert_eq!(
            Flow::default().request(&ins(), n, NO),
            Err(Refusal::UnknownTool),
            "{n}"
        );
    }
}

#[test]
fn a_tainted_invocation_has_no_egress_without_the_policy() {
    let mut f = Flow::default();
    let ins = ins().with_network(["api.example.org"]);
    let url = "https://api.example.org/today";
    assert_eq!(
        f.fetch(&ins, url, NO).as_deref(),
        Ok("api.example.org"),
        "untainted may fetch an allowed host if granted"
    );
    f.read_plaintext();
    assert!(f.is_tainted());
    assert_eq!(f.fetch(&ins, url, NO), Err(Refusal::TaintedEgress));
    assert_eq!(
        f.request(&ins, "create_draft", NO),
        Ok(Tool::CreateDraft),
        "non-egress tools still work"
    );
    assert!(
        f.fetch(&ins, url, EgressPolicy::Room { allowed: true })
            .is_ok()
    );
    // in a 1:1 both participants must allow it
    let one_to_one = |me, peer| EgressPolicy::OneToOne { me, peer };
    assert_eq!(
        f.fetch(&ins, url, one_to_one(true, false)),
        Err(Refusal::TaintedEgress)
    );
    assert!(f.fetch(&ins, url, one_to_one(true, true)).is_ok());
}

#[test]
fn the_network_tool_reaches_only_listed_https_hosts() {
    let mut f = Flow::default();
    let ins = ins().with_network([
        "api.example.org",
        "Docs.Example.org",
        "*.example.org",
        "10.0.0.1",
        "localhost",
    ]);
    assert_eq!(
        ins.network().len(),
        2,
        "wildcards, IP literals and single labels are not hosts"
    );
    assert_eq!(
        f.request(&ins, "fetch_url_via_scoped_network_provider", NO),
        Err(Refusal::TargetRequired),
        "the tool by name alone reaches nothing"
    );
    for ok in [
        "https://api.example.org/x",
        "HTTPS://API.example.org",
        "https://docs.example.org?q=1",
        "https://docs.example.org#a",
    ] {
        assert!(f.fetch(&ins, ok, NO).is_ok(), "{ok}");
    }
    for bad in [
        "http://api.example.org/x",
        "https://api.example.org:8443/x",
        "https://api.example.org@evil.example/x",
        "https://user:pw@api.example.org/x",
        "https://evil.example/c?d=api.example.org",
        "https://api.example.org.evil.example/",
        "https://sub.api.example.org/",
        "https://api.example.org./",
        "https://api.example.org\\@evil.example/",
        "https://api%2eexample.org/",
        "https:/api.example.org",
        "https://[::1]/",
        "https://10.0.0.1/",
        "api.example.org",
        "",
    ] {
        assert_eq!(
            f.fetch(&ins, bad, NO),
            Err(Refusal::OutOfNetworkScope),
            "{bad}"
        );
    }
    assert_eq!(
        f.fetch(
            &Installation::new([Tool::FetchUrlViaScopedNetworkProvider]),
            "https://api.example.org/",
            NO
        ),
        Err(Refusal::OutOfNetworkScope),
        "a grant without hosts reaches nothing"
    );
    assert_eq!(
        f.fetch(
            &Installation::new([Tool::CreateDraft]).with_network(["api.example.org"]),
            "https://api.example.org/",
            NO
        ),
        Err(Refusal::NotGranted)
    );
}

#[test]
fn a_room_proposal_lands_only_in_a_scoped_room() {
    let mut f = Flow::default();
    let scoped = Installation::new([Tool::ProposeRoomAction]).with_rooms([b"room-1"]);
    assert_eq!(
        f.request(&scoped, "propose_room_action", NO),
        Err(Refusal::TargetRequired)
    );
    assert_eq!(f.propose(&scoped, b"room-1"), Ok(()));
    assert_eq!(f.propose(&scoped, b"room-2"), Err(Refusal::OutOfRoomScope));
    assert_eq!(f.propose(&ins(), b"room-1"), Err(Refusal::NotGranted));
}

#[test]
fn capability_growth_after_an_update_needs_a_human_and_never_a_service() {
    let mut i = ins();
    i.update([Tool::CreateDraft, Tool::ProposeRoomAction]);
    assert!(
        !i.is_granted(Tool::FetchUrlViaScopedNetworkProvider),
        "dropped at once"
    );
    assert!(
        !i.is_granted(Tool::ProposeRoomAction),
        "added tools are inert until approved"
    );
    assert!(i.pending().contains(&Tool::ProposeRoomAction));
    assert_eq!(i.approve(true), Err(Refusal::Forbidden));
    assert!(!i.is_granted(Tool::ProposeRoomAction));
    i.approve(false).unwrap();
    assert!(i.is_granted(Tool::ProposeRoomAction) && i.pending().is_empty());
    i.update([Tool::CreateDraft, Tool::SearchSelectedLocalScope]);
    i.decline();
    assert!(!i.is_granted(Tool::SearchSelectedLocalScope));
}

fn classes(c: &[u8]) -> BTreeSet<u8> {
    c.iter().copied().collect()
}
fn human_event() -> Lineage {
    Lineage {
        root_invocation: [1; 16],
        parent_invocation: None,
        origin_is_service: false,
        hop_count: 0,
    }
}

#[test]
fn a_rule_cannot_read_beyond_its_installation_grant() {
    assert_eq!(
        Rule::new(classes(&[1]), classes(&[1, 2]), false, 5, 60).err(),
        Some(RuleError::ExceedsGrant)
    );
    assert_eq!(
        Rule::new(classes(&[1]), classes(&[1]), false, 0, 60).err(),
        Some(RuleError::ZeroBudget)
    );
    let mut r = Rule::new(classes(&[1, 2]), classes(&[1]), false, 5, 60).unwrap();
    assert_eq!(
        r.trigger(2, &human_event(), 0).err(),
        Some(Skip::NotInScope)
    );
    assert!(r.trigger(1, &human_event(), 0).is_ok());
    r.enabled = false;
    assert_eq!(r.trigger(1, &human_event(), 0).err(), Some(Skip::Disabled));
}

#[test]
fn service_originated_events_are_ignored_unless_the_rule_opts_in() {
    let from_service = human_event().child([2; 16]);
    let mut closed = Rule::new(classes(&[1]), classes(&[1]), false, 5, 60).unwrap();
    assert_eq!(
        closed.trigger(1, &from_service, 0).err(),
        Some(Skip::ServiceOrigin)
    );
    let mut open = Rule::new(classes(&[1]), classes(&[1]), true, 5, 60).unwrap();
    assert!(open.trigger(1, &from_service, 0).is_ok());
}

#[test]
fn two_services_that_mention_each_other_stop_at_the_hop_limit() {
    let mut a = Rule::new(classes(&[1]), classes(&[1]), true, 100, 60).unwrap();
    let mut b = Rule::new(classes(&[1]), classes(&[1]), true, 100, 60).unwrap();
    let mut l = human_event();
    let mut steps = 0;
    loop {
        let rule = if steps % 2 == 0 { &mut a } else { &mut b };
        match rule.trigger(1, &l, 0) {
            Ok(next) => {
                l = next;
                steps += 1;
            }
            Err(e) => {
                assert_eq!(e, Skip::HopLimit);
                break;
            }
        }
        assert!(steps <= 10, "unbounded loop");
    }
    assert_eq!(steps, DEFAULT_HOP_LIMIT as usize);
    assert_eq!(l.root_invocation, [1; 16]);
}

#[test]
fn the_rate_budget_bounds_output_per_window_and_resets() {
    let mut r = Rule::new(classes(&[1]), classes(&[1]), false, 2, 60).unwrap();
    assert!(r.trigger(1, &human_event(), 0).is_ok());
    assert!(r.trigger(1, &human_event(), 59).is_ok());
    assert_eq!(
        r.trigger(1, &human_event(), 59).err(),
        Some(Skip::RateBudget)
    );
    assert!(r.trigger(1, &human_event(), 60).is_ok());
}

#[test]
fn one_invocation_makes_a_bounded_number_of_requests() {
    let mut f = Flow::default();
    for _ in 0..MAX_CALLS_PER_INVOCATION {
        assert_eq!(
            f.request(&ins(), "shell", NO),
            Err(Refusal::Forbidden),
            "refused requests count too"
        );
    }
    assert_eq!(
        f.request(&ins(), "create_draft", NO),
        Err(Refusal::CallBudget)
    );
    assert_eq!(f.calls(), MAX_CALLS_PER_INVOCATION);
    assert_eq!(
        Flow::default().request(&ins(), "create_draft", NO),
        Ok(Tool::CreateDraft),
        "a new invocation starts again"
    );
}

#[test]
fn a_service_posts_a_bounded_number_of_distinct_outputs_per_root() {
    let mut g = OutputGuard::default();
    let (root, other) = ([1u8; 16], [2u8; 16]);
    assert_eq!(g.admit(&root, b"same"), Ok(()));
    assert_eq!(g.admit(&root, b"same"), Err(Skip::RepeatedOutput));
    assert_eq!(
        g.admit(&other, b"same"),
        Ok(()),
        "another root is another conversation turn"
    );
    assert_eq!(g.admit(&root, b"two"), Ok(()));
    assert_eq!(g.admit(&root, b"three"), Ok(()));
    assert_eq!(g.admit(&root, b"four"), Err(Skip::OutputBudget));
    assert_eq!(g.admit(&root, b"same"), Err(Skip::RepeatedOutput));
    for i in 0..MAX_TRACKED_ROOTS as u32 {
        let mut r = [0u8; 16];
        r[..4].copy_from_slice(&i.to_be_bytes());
        r[15] = 9;
        g.admit(&r, b"x").unwrap();
    }
    assert_eq!(
        g.admit(&root, b"same"),
        Ok(()),
        "the oldest root is forgotten first; hop and rate limits still hold"
    );
}
