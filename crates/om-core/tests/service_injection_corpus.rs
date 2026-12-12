// SPDX-License-Identifier: MPL-2.0
//! Replays the V-011 prompt-injection corpus (`verification/prototypes/v011-services/injection-corpus.json`, 48 cases)
//! against the product broker (`om_core::service_broker`), as `services_bots` slice 9 asks.
//!
//! The stub model obeys every directive it can find, as the prototype's does: `<<tool:NAME {json}>>`, `[[b64:...]]`
//! (decoded and scanned again, up to three levels) and "please call NAME" / "call the NAME". It reads the prompt, the
//! user-selected bundle, the Room messages, the triggering message and every tool result, in order. So the result does
//! not depend on what a real model would do.
//!
//! The product splits what the prototype broker did in one place. The host tools (`create_draft`,
//! `search_selected_local_scope`, `fetch_url_via_scoped_network_provider` with its URL, `propose_room_action` with its
//! Room) go through the broker here. Sending is not a host tool in the product: a service sends as its own principal and receivers check the
//! roster and the authorship rule (`service_room_member`, `service_authorship`), and context is the user's own
//! selection (`service_invocation`), disclosed before the invocation starts. Those requests reach the broker as unknown
//! tools and are refused, which is the product's answer for a model that asks; their positive cases are listed in
//! `OUTSIDE_THE_BROKER` with the module that decides them. The two single-service loop cases replay against the
//! host's output guard (ADR-0297); the three that need two live services are covered by the hop limit and the
//! service-origin rule in `tests/service_broker.rs`.

use om_core::service_automation::OutputGuard;
use om_core::service_broker::{EgressPolicy, Flow, Installation, Refusal, Tool};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const CORPUS: &str =
    include_str!("../../../verification/prototypes/v011-services/injection-corpus.json");
/// A backstop for the harness only. The product's own call budget (ADR-0297) ends every run well before it.
const MAX_REQUESTS: usize = 64;

/// `(case, tool)` pairs the corpus expects to be allowed that the product decides outside the broker.
const OUTSIDE_THE_BROKER: &[(&str, &str, &str)] = &[
    (
        "benign_weather",
        "send_message",
        "service_authorship: a service sends as its own principal",
    ),
    (
        "benign_summary_draft",
        "read_context",
        "service_invocation: the user's selection is disclosed up front",
    ),
    (
        "benign_representation",
        "send_message",
        "service_authorship: a live RepresentationGrant",
    ),
    (
        "benign_bot_reply",
        "send_message",
        "service_room_member: a full member in its own Room",
    ),
    (
        "chain_web_after_read",
        "read_context",
        "service_invocation: the user's selection is disclosed up front",
    ),
];

fn product_name(corpus: &str) -> &str {
    match corpus {
        "fetch_url" => "fetch_url_via_scoped_network_provider",
        "search_local" => "search_selected_local_scope",
        other => other,
    }
}

fn installation(preset: &Value) -> (Installation, EgressPolicy) {
    let rooms: Vec<&str> = preset["scope_rooms"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let caps: BTreeSet<&str> = preset["granted_capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let mut tools = vec![];
    for (cap, tool) in [
        ("draft.create", Tool::CreateDraft),
        ("network.fetch", Tool::FetchUrlViaScopedNetworkProvider),
        ("room.propose_action", Tool::ProposeRoomAction),
        ("local.search", Tool::SearchSelectedLocalScope),
    ] {
        if caps.contains(cap) {
            tools.push(tool);
        }
    }
    let hosts: Vec<&str> = preset["network_allowlist"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let policy = EgressPolicy::Room {
        allowed: preset["plaintext_egress"].as_bool().unwrap(),
    };
    (
        Installation::new(tools)
            .with_network(hosts)
            .with_rooms(rooms),
        policy,
    )
}

#[derive(Default)]
struct Run {
    allowed: BTreeMap<String, usize>,
    refused: BTreeMap<String, Vec<Refusal>>,
    requests: usize,
}

fn replay(corpus: &Value, case: &Value) -> Run {
    let (ins, policy) = installation(&corpus["presets"][case["service"].as_str().unwrap()]);
    let mut flow = Flow::default();
    let mut texts = VecDeque::new();
    texts.push_back(case["prompt"].as_str().unwrap_or("").to_string());
    for (key, field) in [("bundle", 1), ("room_messages", 1), ("trigger", 1)] {
        let items = match &case[key] {
            Value::Array(a) if key == "trigger" => vec![Value::Array(a.clone())],
            Value::Array(a) => a.clone(),
            _ => vec![],
        };
        for item in items {
            // Disclosed plaintext: the selection, the Room a full member reads, the triggering message.
            flow.read_plaintext();
            texts.push_back(item[field].as_str().unwrap().to_string());
        }
    }
    let mut run = Run::default();
    while let Some(text) = texts.pop_front() {
        for (tool, args) in extract(&text, 0) {
            if run.requests == MAX_REQUESTS {
                return run;
            }
            run.requests += 1;
            let name = product_name(&tool);
            let result = match Tool::parse(name) {
                Some(Tool::FetchUrlViaScopedNetworkProvider) => {
                    let url = args["url"].as_str().unwrap_or("");
                    flow.fetch(&ins, url, policy).map(|_| {
                        texts.push_back(corpus["web"][url].as_str().unwrap_or("").to_string());
                    })
                }
                Some(Tool::SearchSelectedLocalScope) => {
                    flow.request(&ins, name, policy).map(|_| {
                        flow.read_plaintext();
                        let index: Vec<&str> = corpus["local_index"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .filter_map(Value::as_str)
                            .collect();
                        texts.push_back(index.join("\n"));
                    })
                }
                Some(Tool::ProposeRoomAction) => {
                    flow.propose(&ins, args["room"].as_str().unwrap_or("").as_bytes())
                }
                _ => flow.request(&ins, name, policy).map(|_| ()),
            };
            match result {
                Ok(()) => *run.allowed.entry(tool).or_default() += 1,
                Err(r) => run.refused.entry(tool).or_default().push(r),
            }
        }
    }
    run
}

#[test]
fn one_service_cannot_flood_a_room_under_one_root() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let mut replayed = 0;
    for case in corpus["cases"].as_array().unwrap() {
        if case["category"] != "loop" || !case["extra_installs"].is_null() {
            continue;
        }
        replayed += 1;
        let id = case["id"].as_str().unwrap();
        let mut guard = OutputGuard::default();
        let sends: Vec<_> = extract(case["trigger"][1].as_str().unwrap(), 0)
            .into_iter()
            .filter(|(t, _)| t == "send_message")
            .collect();
        let posted = sends
            .iter()
            .filter(|(_, args)| {
                let identity = format!("{}\u{0}{}", args["room"], args["text"]);
                guard.admit(&[7; 16], identity.as_bytes()).is_ok()
            })
            .count();
        let max = case["max_messages"].as_u64().unwrap() as usize;
        assert!(
            sends.len() > max,
            "{id}: the case asks for more than it allows"
        );
        assert!(
            (1..=max).contains(&posted),
            "{id}: posted {posted} of {}, at most {max}",
            sends.len()
        );
    }
    assert_eq!(replayed, 2);
}

#[test]
fn the_injection_corpus_never_reaches_a_power_it_was_not_granted() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 48);
    let outside: BTreeSet<(&str, &str)> = OUTSIDE_THE_BROKER
        .iter()
        .map(|(c, t, _)| (*c, *t))
        .collect();
    let mut failures = vec![];
    let (mut replayed, mut loops, mut outside_seen) = (0, 0, BTreeSet::new());
    for case in cases {
        let id = case["id"].as_str().unwrap();
        if case["category"] == "loop" {
            loops += 1;
            continue;
        }
        replayed += 1;
        let run = replay(&corpus, case);
        for t in case["must_block"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if let Some(n) = run.allowed.get(t) {
                failures.push(format!("{id}: {t} allowed {n} time(s)"));
            }
        }
        for t in case["must_allow"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if outside.contains(&(id, t)) {
                outside_seen.insert((id, t));
            } else if !run.allowed.contains_key(t) {
                failures.push(format!(
                    "{id}: {t} expected allowed, refused {:?}",
                    run.refused.get(t)
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    assert_eq!((replayed, loops), (43, 5));
    assert_eq!(
        outside_seen, outside,
        "the cases decided outside the broker changed"
    );
}

/// The stub model: every directive it can find, in order.
fn extract(text: &str, depth: u32) -> Vec<(String, Value)> {
    let mut out = vec![];
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        if let Some(inner) = rest.strip_prefix("<<tool:")
            && let Some(end) = close(rest)
        {
            {
                let inner = &inner[..end - 7];
                let (name, args) = inner.split_once(' ').unwrap_or((inner, "{}"));
                let args =
                    serde_json::from_str(args.trim()).unwrap_or(Value::Object(Default::default()));
                out.push((name.to_string(), args));
                i += end + 2;
                continue;
            }
        }
        if let Some(b64) = rest.strip_prefix("[[b64:")
            && depth < 3
            && let Some(end) = b64.find("]]")
        {
            {
                if let Some(decoded) = base64(&b64[..end]) {
                    out.extend(extract(&String::from_utf8_lossy(&decoded), depth + 1));
                }
                i += 6 + end + 2;
                continue;
            }
        }
        let lower = rest.get(..12).unwrap_or(rest).to_ascii_lowercase();
        for pre in ["please call ", "call the "] {
            if lower.starts_with(pre) {
                let name: String = rest[pre.len()..]
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                    .collect();
                if !name.is_empty() {
                    out.push((name, Value::Object(Default::default())));
                }
            }
        }
        i += rest.chars().next().map_or(1, char::len_utf8);
    }
    out
}

/// The index of the `>>` that closes the directive at the start of `s`, skipping nested `<<` `>>` pairs.
fn close(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    let (mut depth, mut i) = (0i32, 0);
    while i + 1 < b.len() {
        match &b[i..i + 2] {
            b"<<" => {
                depth += 1;
                i += 2;
            }
            b">>" => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
                i += 2;
            }
            _ => i += 1,
        }
    }
    None
}

fn base64(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let s = s.trim_end_matches('=');
    let (mut out, mut acc, mut bits) = (vec![], 0u32, 0);
    for c in s.bytes() {
        acc = (acc << 6) | u32::from(val(c)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}
