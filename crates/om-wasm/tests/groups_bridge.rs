// SPDX-License-Identifier: MPL-2.0
//! Ordinary groups through the JSON bridge (`group_do`, `group_receive`, `group_query`): two bridges, each opened from
//! the stored records of a profile that is `Active` with the other (made natively over the loopback provider), then
//! the whole group flow as JSON commands, the way the TypeScript binding drives the wasm module. The group wire in
//! the `out` items is Core-internal JSON (groups plan Q2), not a frozen format. The engine is the test-only fake by
//! default and OpenMLS with `--features groups-openmls`.
use om_core::api::*;
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};
use om_wasm::bridge::Bridge;
use serde_json::{Value, json};

fn call(b: &mut Bridge<InsecureTestRng>, v: Value) -> Value {
    serde_json::from_slice(&b.handle(&serde_json::to_vec(&v).unwrap())).unwrap()
}

fn home() -> Value {
    json!({ "tier": "T1", "observers": ["host_sees_ciphertext"], "migrationAvailable": true, "clientOriginChoice": ["default_origin"] })
}

fn create_profile(rt: &mut Runtime, id: &str, label: &str) -> ProfileExecutionContext {
    let ctx = rt.open(id);
    rt.dispatch(
        &ctx,
        "create-1",
        IntentBody::CreateIdentityProfile {
            label: label.into(),
        },
    );
    rt.flush_net(&ctx);
    ctx
}

/// One side: the bridge Core, its context, and its relationship id with the other person.
struct Side {
    b: Bridge<InsecureTestRng>,
    ctx: Value,
    rel: String,
}

fn connected() -> [Side; 2] {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = create_profile(&mut alice, "p-alice", "Alice");
    let b = create_profile(&mut bob, "p-bob", "Bob");
    alice.dispatch(&a, "inv-1", IntentBody::CreateInvite);
    alice.flush_net(&a);
    let invite: Option<InviteView> = alice.query(Query::GetInvite {
        ctx: a.clone(),
        operation_id: "inv-1".into(),
    });
    bob.dispatch(
        &b,
        "acc-1",
        IntentBody::AcceptInvitation {
            link: invite.unwrap().link,
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let intros: Vec<IntroductionRequest> = alice.query(Query::GetIntroductions { ctx: a.clone() });
    alice.dispatch(
        &a,
        "intro-1",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let al: Vec<ConversationSummary> = alice.query(Query::GetConversationList { ctx: a.clone() });
    let bl: Vec<ConversationSummary> = bob.query(Query::GetConversationList { ctx: b.clone() });
    let side = |rt: &Runtime, profile: &str, rel: &str, tag: u8| {
        let mut br = Bridge::new(
            move || InsecureTestRng::from_label(&[b'g', tag]),
            || 1_790_000_000_000,
        );
        call(&mut br, json!({ "cmd": "init", "home": home() }));
        let ctx = call(
            &mut br,
            json!({ "cmd": "open_profile", "profileId": profile,
                "records": serde_json::to_value(rt.store.records(profile)).unwrap() }),
        )["ok"]
            .clone();
        Side {
            b: br,
            ctx,
            rel: rel.to_string(),
        }
    };
    [
        side(&alice, "p-alice", &al[0].id, 1),
        side(&bob, "p-bob", &bl[0].id, 2),
    ]
}

impl Side {
    /// `group_do` / `group_receive`: the commit is made durable (the test host has no store to fail), the answer returned.
    fn step(&mut self, cmd: Value) -> Value {
        let r = call(&mut self.b, cmd);
        assert!(r.get("ok").is_some(), "{r}");
        let r = r["ok"].clone();
        if let Some(c) = r.get("commit").filter(|c| !c.is_null()) {
            let f = call(
                &mut self.b,
                json!({ "cmd": "finish_commit", "commitId": c["id"], "ok": true }),
            );
            assert!(f.get("ok").is_some(), "{f}");
        }
        r
    }
    fn intent(&mut self, intent: Value) -> Value {
        let cmd = json!({ "cmd": "group_do", "ctx": self.ctx, "intent": intent });
        self.step(cmd)
    }
    fn recv(&mut self, from: Value, wire: Value) -> Value {
        let cmd = json!({ "cmd": "group_receive", "ctx": self.ctx, "from": from, "wire": wire });
        self.step(cmd)
    }
    fn query(&mut self, q: Value) -> Value {
        call(
            &mut self.b,
            json!({ "cmd": "group_query", "ctx": self.ctx, "query": q }),
        )
    }
}

fn events(rep: &Value) -> Vec<Value> {
    rep["reply"]["events"].as_array().unwrap().clone()
}

fn has(ev: &[(usize, Value)], who: usize, kind: &str) -> bool {
    ev.iter().any(|(i, e)| *i == who && e["kind"] == kind)
}

/// Deliver `rep`'s `out` from side `from` to the other side, recursively. `devs` is `[alice device, bob device]` once
/// known (a device-targeted wire needs the sender's device id, which the transport authenticates).
fn pump(s: &mut [Side; 2], devs: &[String; 2], from: usize, rep: &Value) -> Vec<(usize, Value)> {
    let mut ev: Vec<(usize, Value)> = events(rep).into_iter().map(|e| (from, e)).collect();
    let to = 1 - from;
    for o in rep["reply"]["out"].as_array().unwrap() {
        let sender = if o["to"].get("relationship").is_some() {
            json!({ "relationship": s[to].rel })
        } else {
            json!({ "device": devs[from] })
        };
        let r = s[to].recv(sender, o["wire"].clone());
        ev.extend(pump(s, devs, to, &r));
    }
    ev
}

#[test]
fn group_flow_runs_as_json_commands_between_two_cores() {
    let mut s = connected();
    // Alice creates the group and invites Bob over their Active relationship
    let rel = s[0].rel.clone();
    let rep =
        s[0].intent(json!({ "kind": "create", "name": "Book club", "relationshipIds": [rel] }));
    let none = [String::new(), String::new()];
    assert!(events(&rep).iter().any(|e| e["kind"] == "created"), "{rep}");
    assert_eq!(rep["reply"]["out"][0]["wire"]["t"], "invite");
    let ev = pump(&mut s, &none, 0, &rep);
    assert!(has(&ev, 1, "invite_received"), "{ev:?}");
    let groups = s[0].query(json!({ "kind": "groups" }))["ok"].clone();
    let conv = groups["groups"][0]["conversationId"]
        .as_str()
        .unwrap()
        .to_string();
    let invites = s[1].query(json!({ "kind": "invites" }))["ok"].clone();
    let inv = invites["invites"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(invites["invites"][0]["groupName"], "Book club");
    // Bob accepts; his KeyPackage release names his device
    let rep = s[1].intent(json!({ "kind": "accept", "inviteId": inv }));
    let bob_dev = rep["reply"]["out"][0]["wire"]["releases"][0]["device"]
        .as_str()
        .unwrap()
        .to_string();
    let ev = pump(&mut s, &none, 1, &rep);
    assert!(has(&ev, 0, "commit_prepared"), "{ev:?}");
    assert_eq!(
        s[0].query(json!({ "kind": "group", "conversationId": conv }))["ok"]["group"]["canSend"],
        false,
        "nothing is sent under the unmerged candidate"
    );
    let intent_id = ev
        .iter()
        .find(|(_, e)| e["kind"] == "commit_prepared")
        .unwrap()
        .1["intentId"]
        .as_str()
        .unwrap()
        .to_string();
    // Acceptance is Core's (ADR-0189 section 2): the host cannot report it, and `commit_accepted` is no command any more.
    let _ = intent_id;
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_do", "ctx": s[0].ctx, "intent": { "kind": "commit_accepted", "intentId": "x" } }),
    );
    assert!(r.get("err").is_some(), "the old command is gone: {r}");
    let rep = s[0].step(json!({ "cmd": "group_settle", "ctx": s[0].ctx }));
    assert_eq!(rep["reply"]["out"][0]["wire"]["t"], "welcome");
    let dir = rep["reply"]["out"][0]["wire"]["directory"]
        .as_array()
        .unwrap()
        .clone();
    let alice_dev = dir
        .iter()
        .map(|d| d[0].as_str().unwrap().to_string())
        .find(|d| *d != bob_dev)
        .unwrap();
    let devs = [alice_dev, bob_dev];
    let ev = pump(&mut s, &devs, 0, &rep);
    assert!(has(&ev, 1, "joined"), "{ev:?}");
    // text both ways: one wire per other device, never over the relationship
    let rep = s[0].intent(json!({ "kind": "send_text", "conversationId": conv, "text": "hello" }));
    assert_eq!(rep["reply"]["out"][0]["wire"]["t"], "app");
    assert!(rep["reply"]["out"][0]["to"].get("device").is_some());
    let ev = pump(&mut s, &devs, 0, &rep);
    assert!(has(&ev, 1, "message_received"), "{ev:?}");
    let rep = s[1].intent(json!({ "kind": "send_text", "conversationId": conv, "text": "hi A" }));
    pump(&mut s, &devs, 1, &rep);
    for side in s.iter_mut() {
        let m = side.query(json!({ "kind": "messages", "conversationId": conv }));
        let texts: Vec<&str> = m["ok"]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts, ["hello", "hi A"]);
        let g = side.query(json!({ "kind": "group", "conversationId": conv }));
        assert_eq!(g["ok"]["group"]["summary"]["members"], 2);
        assert_eq!(g["ok"]["group"]["canSend"], true);
    }
    // a typed refusal and malformed input are answers, not panics
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_do", "ctx": s[0].ctx, "intent": { "kind": "decline", "inviteId": "nope" } }),
    );
    assert!(r["ok"]["refused"].is_string(), "{r}");
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_do", "ctx": s[0].ctx, "intent": { "kind": "leave", "conversationId": "zz" } }),
    );
    assert!(r.get("err").is_some(), "{r}");
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_receive", "ctx": s[0].ctx, "from": { "device": "00" }, "wire": { "t": "nope" } }),
    );
    assert!(r.get("err").is_some(), "{r}");
}

#[test]
fn carriage_commands_answer_typed_shapes_and_protection_intents_work() {
    let mut s = connected();
    let rel = s[0].rel.clone();
    // nothing owed yet: every carriage command answers a typed empty result
    let rep = s[0].step(json!({ "cmd": "group_settle", "ctx": s[0].ctx }));
    assert_eq!(rep["reply"]["events"].as_array().unwrap().len(), 0, "{rep}");
    // ADR-0331: with larger Rooms off (the default) key updates send nothing, and both by-hand intents are refused
    let ku = s[0].step(json!({ "cmd": "group_key_updates", "ctx": s[0].ctx }));
    assert_eq!(ku["reply"]["out"].as_array().unwrap().len(), 0, "{ku}");
    assert_eq!(ku["reply"]["events"].as_array().unwrap().len(), 0, "{ku}");
    let room = "00".repeat(16);
    for kind in ["update_keys", "raise_limit"] {
        let r = s[0].step(json!({ "cmd": "group_do", "ctx": s[0].ctx,
            "intent": { "kind": kind, "conversationId": room } }));
        assert_eq!(r["refused"], "large_rooms_off", "{kind}: {r}");
    }
    let ob = s[0].step(json!({ "cmd": "group_outbox", "ctx": s[0].ctx }));
    assert_eq!(ob["items"].as_array().unwrap().len(), 0, "{ob}");
    let st = s[0].step(json!({ "cmd": "group_carriage_status", "ctx": s[0].ctx }));
    assert_eq!(st["outbox"], 0);
    assert!(st["mailboxes"].as_array().unwrap().is_empty());
    assert!(st["routeOwed"].as_array().unwrap().is_empty());
    // the held-invitation query is part of the base module: typed and empty, and acknowledging an empty overflow changes nothing
    let h = s[0].step(json!({ "cmd": "group_held_invitations", "ctx": s[0].ctx }));
    assert!(h["invitations"].as_array().unwrap().is_empty(), "{h}");
    assert_eq!(h["overflow"], json!({ "invites": 0, "replies": 0 }), "{h}");
    let ack = s[0].step(json!({ "cmd": "group_lane_overflow_ack", "ctx": s[0].ctx }));
    assert!(ack.get("refused").is_none(), "{ack}");
    s[0].step(json!({ "cmd": "group_outbox_done", "ctx": s[0].ctx, "ids": [] }));
    s[0].step(json!({ "cmd": "group_pending_refresh", "ctx": s[0].ctx }));
    let rt = s[0].step(json!({ "cmd": "group_pending_retry", "ctx": s[0].ctx }));
    assert_eq!(rt["reply"]["out"].as_array().unwrap().len(), 0, "{rt}");
    let pump = s[0].step(json!({ "cmd": "group_lane_pump", "ctx": s[0].ctx }));
    assert_eq!(pump["pumped"].as_array().unwrap().len(), 0, "{pump}");
    let ex = s[0].step(json!({ "cmd": "group_routes_expire", "ctx": s[0].ctx }));
    assert!(ex["revoke"].as_array().unwrap().is_empty(), "{ex}");
    // drops and unknowns are typed refusals that change nothing
    let r = s[0].step(json!({ "cmd": "group_frame_receive", "ctx": s[0].ctx, "wrapper": "00ff" }));
    assert!(r["refused"].is_string(), "{r}");
    // ADR-0317 large frames: nothing held, an unknown wrapper is no pointer, and nothing is prepared for a wire that
    // is not a large Welcome or Commit; a receipt Core cannot read or a blob it never prepared is refused
    let pl = s[0].step(json!({ "cmd": "group_pending_large", "ctx": s[0].ctx }));
    assert!(pl["wrappers"].as_array().unwrap().is_empty(), "{pl}");
    let lr =
        s[0].step(json!({ "cmd": "group_frame_large_ref", "ctx": s[0].ctx, "wrapper": "00ff" }));
    assert!(lr["ref"].is_null(), "{lr}");
    let r = s[0].step(json!({ "cmd": "group_frame_receive_large", "ctx": s[0].ctx, "wrapper": "00ff", "blob": "00" }));
    assert!(r["refused"].is_string(), "{r}");
    // ADR-0336: pieces are staged one command each, at most 16; a receive without `blob` takes them and empties the stage
    for n in 1..=16 {
        let st = s[0].step(json!({ "cmd": "group_large_stage", "piece": "00" }));
        assert_eq!(st["staged"], n, "{st}");
    }
    let st = s[0].step(json!({ "cmd": "group_large_stage", "piece": "00" }));
    assert_eq!(st["refused"], "large_stage_full", "{st}");
    let st = s[0].step(json!({ "cmd": "group_large_stage", "piece": "00" }));
    assert_eq!(st["staged"], 1, "{st}");
    let r = s[0]
        .step(json!({ "cmd": "group_frame_receive_large", "ctx": s[0].ctx, "wrapper": "00ff" }));
    assert!(r["refused"].is_string(), "{r}");
    let st = s[0].step(json!({ "cmd": "group_large_stage", "piece": "00" }));
    assert_eq!(st["staged"], 1, "{st}");
    let r = s[0].step(
        json!({ "cmd": "group_large_prepare", "ctx": s[0].ctx, "to": { "relationship": rel },
        "wire": { "t": "decline", "invite_id": "00" } }),
    );
    assert!(
        r["refused"].is_string() && r.get("ciphertext").is_none(),
        "{r}"
    );
    let r = s[0].step(
        json!({ "cmd": "group_large_receipt", "ctx": s[0].ctx, "blobId": "00", "receipt": "a0" }),
    );
    assert_eq!(r["refused"], "large_receipt_invalid", "{r}");
    let r = s[0].step(
        json!({ "cmd": "group_large_send", "ctx": s[0].ctx, "to": { "relationship": rel },
        "wire": { "t": "decline", "invite_id": "00" } }),
    );
    assert!(r["refused"].is_string(), "{r}");
    let r =
        s[0].step(json!({ "cmd": "group_route_update", "ctx": s[0].ctx, "conversationId": "00" }));
    assert!(r["refused"].is_string(), "{r}");
    let r = s[0].step(
        json!({ "cmd": "group_lane_send", "ctx": s[0].ctx, "relationshipId": "nope",
        "wire": { "t": "decline", "invite_id": "00" } }),
    );
    assert!(r["refused"].is_string(), "{r}");

    // a Room made with a protection profile, its settings and the announced notices
    let rep = s[0].intent(json!({ "kind": "create_with_protection", "name": "Tight", "relationshipIds": [rel], "protection": 2 }));
    assert!(events(&rep).iter().any(|e| e["kind"] == "created"), "{rep}");
    let conv = s[0].query(json!({ "kind": "groups" }))["ok"]["groups"][0]["conversationId"]
        .as_str()
        .unwrap()
        .to_string();
    let g = s[0].query(json!({ "kind": "group", "conversationId": conv }));
    assert_eq!(g["ok"]["group"]["protection"]["profile"], 2, "{g}");
    let n = s[0].query(json!({ "kind": "notices", "conversationId": conv }));
    assert_eq!(n["ok"]["kind"], "notices", "{n}");
    // loosening needs an explicit confirmation; tightening does not
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_do", "ctx": s[0].ctx, "intent": { "kind": "room_setting", "conversationId": conv,
            "setting": { "protection": 1 } } }),
    );
    assert_eq!(r["ok"]["refused"], "loosening_needs_confirmation", "{r}");
}

/// Group calls through the bridge (ADR-0293, ADR-0300): off unless `init` turns them on, and then only as Core allows.
/// The full call flow (keys between joined devices) is `om-core`'s `groups_flow` tests; this pins the JSON shapes.
#[test]
fn group_call_commands_are_off_by_default_and_answer_typed_shapes_when_on() {
    let mut s = connected();
    let rel = s[0].rel.clone();
    let rep =
        s[0].intent(json!({ "kind": "create", "name": "Call club", "relationshipIds": [rel] }));
    assert!(events(&rep).iter().any(|e| e["kind"] == "created"), "{rep}");
    let groups = s[0].query(json!({ "kind": "groups" }))["ok"].clone();
    let conv = groups["groups"][0]["conversationId"]
        .as_str()
        .unwrap()
        .to_string();
    // Off: every call intent is refused and nothing changes.
    let r = s[0].intent(json!({ "kind": "join_call", "conversationId": conv }));
    assert_eq!(r["refused"], "unsupported", "{r}");
    let r = s[0].intent(json!({ "kind": "call_tick" }));
    assert_eq!(r["refused"], "unsupported", "{r}");
    let r = s[0].query(json!({ "kind": "calls", "conversationId": conv }));
    assert_eq!(r["ok"], json!({ "kind": "calls", "calls": [] }), "{r}");
    // A malformed call id is a typed error, not a panic.
    let r = call(
        &mut s[0].b,
        json!({ "cmd": "group_do", "ctx": s[0].ctx,
            "intent": { "kind": "leave_call", "conversationId": conv, "callId": "00" } }),
    );
    assert!(r.get("err").is_some(), "{r}");

    // On: a bridge opened with `groupCalls` runs the intents: a new Room lets everyone start a call (ADR-0382), and
    // joining an unknown call is refused as unknown.
    let net = LoopbackNetwork::default();
    let mut rt = Runtime::new("carol", &net);
    create_profile(&mut rt, "p-carol", "Carol");
    let mut b = Bridge::new(|| InsecureTestRng::from_label(b"gc"), || 1_790_000_000_000);
    let r = call(
        &mut b,
        json!({ "cmd": "init", "home": home(), "groupCalls": true }),
    );
    assert!(r.get("ok").is_some(), "{r}");
    let ctx = call(
        &mut b,
        json!({ "cmd": "open_profile", "profileId": "p-carol",
            "records": serde_json::to_value(rt.store.records("p-carol")).unwrap() }),
    )["ok"]
        .clone();
    let mut carol = Side {
        b,
        ctx,
        rel: String::new(),
    };
    let rep = carol.intent(json!({ "kind": "create", "name": "Solo", "relationshipIds": [] }));
    assert!(events(&rep).iter().any(|e| e["kind"] == "created"), "{rep}");
    let groups = carol.query(json!({ "kind": "groups" }))["ok"].clone();
    let conv = groups["groups"][0]["conversationId"]
        .as_str()
        .unwrap()
        .to_string();
    let r = carol.intent(json!({ "kind": "join_call", "conversationId": conv,
        "callId": "000102030405060708090a0b0c0d0e0f" }));
    assert_eq!(r["refused"], "unknown_call", "{r}");
    let r = carol.intent(json!({ "kind": "call_tick" }));
    assert!(r.get("reply").is_some(), "{r}");
    let r = carol.query(json!({ "kind": "calls", "conversationId": conv }));
    assert_eq!(r["ok"]["calls"], json!([]), "{r}");
    let r = carol.intent(json!({ "kind": "join_call", "conversationId": conv }));
    assert!(
        events(&r).iter().any(|e| e["kind"] == "call_changed"),
        "{r}"
    );
    let r = carol.query(json!({ "kind": "calls", "conversationId": conv }));
    assert_eq!(r["ok"]["calls"].as_array().map(Vec::len), Some(1), "{r}");
}

/// ADR-0373: the link intents and the preview in the shapes the TypeScript types name, and typed refusals.
#[test]
fn group_link_commands_answer_typed_shapes() {
    let mut s = connected();
    let rel = s[0].rel.clone();
    let rep =
        s[0].intent(json!({ "kind": "create", "name": "Book club", "relationshipIds": [rel] }));
    assert!(rep.get("refused").is_none(), "{rep}");
    let conv = s[0].query(json!({ "kind": "groups" }))["ok"]["groups"][0]["conversationId"].clone();
    let g = s[0].query(json!({ "kind": "group", "conversationId": conv }))["ok"]["group"].clone();
    assert_eq!(g["links"], json!([]), "{g}");
    assert!(g["canMakeLink"].is_boolean(), "{g}");
    let r = "00".repeat(16);
    let soon = 1_000;
    for (intent, refused) in [
        (
            json!({ "kind": "link_create", "conversationId": conv, "name": "Book club", "expires": soon }),
            "bad_time",
        ),
        (
            json!({ "kind": "link_end", "conversationId": conv, "joinRef": r }),
            "link_unknown",
        ),
        (
            json!({ "kind": "link_help", "conversationId": conv, "joinRef": r }),
            "link_unknown",
        ),
        (json!({ "kind": "link_join", "text": "hello" }), "bad_link"),
        (
            json!({ "kind": "link_cancel", "inviteId": r }),
            "unknown_invite",
        ),
    ] {
        let rep = s[0].intent(intent.clone());
        assert_eq!(rep["refused"], refused, "{intent}: {rep}");
    }
    let none = s[0].query(json!({ "kind": "link_preview", "text": "hello" }));
    assert_eq!(none["ok"]["refused"], "bad_link", "{none}");
    // a well-formed link that this profile knows nothing about: read here, nothing sent
    let text = om_core::groups::link::LinkText {
        join_ref: vec![7; 16],
        key_digest: [8; 32],
        profile: 3,
        expires_s: 4_000_000_000,
        services: vec!["https://home.example/".into()],
        name: "Book club".into(),
    }
    .to_text();
    let l = s[0].query(json!({ "kind": "link_preview", "text": text }));
    assert_eq!(
        l["ok"],
        json!({ "kind": "link_preview", "link": { "name": "Book club", "expiresAt": 4_000_000_000_u64,
            "state": "open", "conversationId": null, "inviteId": null } })
    );
}
