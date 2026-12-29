// SPDX-License-Identifier: MPL-2.0
//! `channel_do` (ADR-0365) through the JSON bridge: the writer's keys and signed bytes are in the commit before the
//! upload, a reopened profile reads the logs before it signs, and a follower sees only what verifies.
#![cfg(feature = "publications")]
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_wasm::bridge::Bridge;
use serde_json::{Value, json};
use std::collections::BTreeMap;

struct Device {
    b: Bridge<InsecureTestRng>,
    ctx: Value,
    store: BTreeMap<String, String>,
}

fn call(b: &mut Bridge<InsecureTestRng>, v: Value) -> Value {
    let out: Value = serde_json::from_slice(&b.handle(&serde_json::to_vec(&v).unwrap())).unwrap();
    assert!(out.get("ok").is_some(), "{out}");
    out["ok"].clone()
}

fn open(seed: &'static [u8], store: BTreeMap<String, String>) -> Device {
    let mut b = Bridge::new(|| InsecureTestRng::from_label(seed), || 1_790_000_000_000);
    call(
        &mut b,
        json!({ "cmd": "init", "home": { "tier": "T1", "observers": [], "migrationAvailable": true,
            "clientOriginChoice": ["default_origin"] } }),
    );
    let records: Vec<Value> = store
        .iter()
        .map(|(k, v)| json!({ "key": k, "value": v }))
        .collect();
    let ctx = call(
        &mut b,
        json!({ "cmd": "open_profile", "profileId": "me", "records": records }),
    );
    Device { b, ctx, store }
}

impl Device {
    /// One command; a commit is made durable before the answer is used.
    fn op(&mut self, op: Value) -> Value {
        let r = call(
            &mut self.b,
            json!({ "cmd": "channel_do", "ctx": self.ctx, "op": op }),
        );
        if let Some(c) = r.get("commit").filter(|c| !c.is_null()) {
            for w in c["writes"].as_array().unwrap() {
                let key = w["key"].as_str().unwrap().to_string();
                match w["value"].as_str() {
                    Some(v) => self.store.insert(key, v.into()),
                    None => self.store.remove(&key),
                };
            }
            call(
                &mut self.b,
                json!({ "cmd": "finish_commit", "commitId": c["id"], "ok": true }),
            );
        }
        r
    }
}

#[test]
fn a_channel_is_written_read_and_resumed() {
    let mut a = open(b"channels-a", BTreeMap::new());
    let made = a.op(json!({ "kind": "create", "name": "News", "description": "Daily" }));
    let id = made["channel"].clone();
    let post = a.op(json!({ "kind": "post", "channel": id, "text": "first" }));
    assert_eq!(post["pending"], post["event"], "{post}");

    // The tab dies before the upload: the reopened profile holds the same signed bytes and signs nothing yet.
    let mut a = open(b"channels-a2", a.store);
    let owned = a.op(json!({ "kind": "owned", "channel": id }));
    assert_eq!(owned["pending"], post["event"]);
    assert_eq!(owned["tipKnown"], false);
    assert_eq!(
        a.op(json!({ "kind": "list" }))["channels"][0]["name"],
        "News"
    );

    let mut f = open(b"channels-f", BTreeMap::new());
    let bad = f.op(
        json!({ "kind": "open", "channel": id, "pin": "00".repeat(32),
        "control": made["control"] }),
    );
    assert_eq!(bad, json!({ "refused": "pin_mismatch" }));
    let seen = f.op(json!({ "kind": "open", "channel": id, "pin": made["pin"],
        "control": made["control"] }));
    assert_eq!(seen["name"], "News", "{seen}");
    let segment = json!({ "publicKey": made["publicKey"], "events": [post["event"]] });
    let seen = f.op(json!({ "kind": "accept", "channel": id, "segment": segment }));
    assert_eq!(seen["posts"][0]["text"], "first", "{seen}");
    assert_eq!(seen["ignored"], 0);

    // The writer reads its logs back, then may sign again.
    a.op(json!({ "kind": "open", "channel": id, "pin": made["pin"], "control": made["control"] }));
    a.op(json!({ "kind": "accept", "channel": id, "segment": segment }));
    let synced = a.op(json!({ "kind": "sync", "channel": id, "control": made["control"] }));
    assert_eq!(synced["tipKnown"], true, "{synced}");
    a.op(json!({ "kind": "uploaded", "channel": id }));
    let edit =
        a.op(json!({ "kind": "edit", "channel": id, "postId": post["postId"], "text": "second" }));
    assert!(edit["commit"].is_object(), "{edit}");
    let seen = f.op(json!({ "kind": "accept", "channel": id,
        "segment": { "publicKey": made["publicKey"], "events": [edit["event"]] } }));
    assert_eq!(seen["posts"][0]["text"], "second", "{seen}");
    assert_eq!(seen["posts"][0]["edited"], true);

    let again = a.op(json!({ "kind": "post", "channel": id, "text": "x" }));
    assert_eq!(again, json!({ "refused": "pending" }));
    assert_eq!(
        a.op(json!({ "kind": "delete", "channel": id }))["done"],
        true
    );
    assert_eq!(a.op(json!({ "kind": "list" }))["channels"], json!([]));
}

#[test]
fn adr_0442_a_poster_asks_is_listed_posts_from_their_own_log_and_is_removed() {
    let mut owner = open(b"posters-o", BTreeMap::new());
    let made = owner.op(json!({ "kind": "create", "name": "Team" }));
    let id = made["channel"].clone();
    let mut ana = open(b"posters-a", BTreeMap::new());
    let open_it = |control: &Value| json!({ "kind": "open", "channel": id, "pin": made["pin"], "control": control });
    ana.op(open_it(&made["control"]));
    let join = json!({ "kind": "join", "channel": id, "channelBeacon": "https://o.example",
        "ownBeacon": "https://a.example" });
    let mine = ana.op(join.clone());
    assert_eq!(mine["status"], "waiting", "{mine}");
    // Asking again gives the same key.
    assert_eq!(ana.op(join)["keyRef"], mine["keyRef"]);
    assert_eq!(
        ana.op(json!({ "kind": "list" }))["writing"][0]["channel"],
        id
    );

    owner.op(open_it(&made["control"]));
    let listed = owner.op(
        json!({ "kind": "add_poster", "channel": id, "keyRef": mine["keyRef"],
        "location": "https://a.example", "label": "Ana" }),
    );
    assert_eq!(listed["posters"][0]["label"], "Ana", "{listed}");
    let seen = ana.op(open_it(&listed["control"]));
    assert_eq!(
        seen["writers"][0]["location"], "https://a.example",
        "{seen}"
    );
    assert_eq!(seen["writers"][0]["current"], true);
    let post = ana.op(json!({ "kind": "post", "channel": id, "text": "hello" }));
    assert!(post["commit"].is_object(), "{post}");
    ana.op(json!({ "kind": "uploaded", "channel": id }));
    let segment = json!({ "publicKey": mine["publicKey"], "events": [post["event"]] });
    let seen = owner.op(json!({ "kind": "accept", "channel": id,
        "control": [listed["control"].as_array().unwrap().last().unwrap()], "segment": segment }));
    assert_eq!(seen["posts"][0]["text"], "hello", "{seen}");
    assert_eq!(seen["posts"][0]["writer"], mine["keyRef"]);

    // A reopened device reads its own log before it signs.
    let mut ana = open(b"posters-a2", ana.store);
    assert_eq!(
        ana.op(json!({ "kind": "posting", "channel": id }))["tipKnown"],
        false
    );
    ana.op(open_it(&listed["control"]));
    ana.op(json!({ "kind": "accept", "channel": id, "segment": segment }));
    let synced = ana.op(json!({ "kind": "sync", "channel": id, "control": listed["control"] }));
    assert_eq!(synced["tipKnown"], true, "{synced}");
    let edit =
        ana.op(json!({ "kind": "edit", "channel": id, "postId": post["postId"], "text": "hi" }));
    assert!(edit["commit"].is_object(), "{edit}");

    let removed =
        owner.op(json!({ "kind": "remove_poster", "channel": id, "keyRef": mine["keyRef"] }));
    assert_eq!(removed["posters"], json!([]), "{removed}");
    let seen = ana.op(open_it(&removed["control"]));
    assert_eq!(seen["posts"], json!([]), "nothing loaded yet: {seen}");
    assert_eq!(
        ana.op(json!({ "kind": "posting", "channel": id }))["status"],
        "removed"
    );
    assert_eq!(
        ana.op(json!({ "kind": "delete", "channel": id }))["done"],
        true
    );
}
