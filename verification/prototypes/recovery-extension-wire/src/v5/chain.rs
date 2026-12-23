// SPDX-License-Identifier: Apache-2.0
//! `RK2-04`: the anchored chain of ADR-0230 sections 5 and 6, its mutations and the writer's 65-state limit.

use super::*;
use om_core::control::{
    RecoveryObservation, has_recovery_signature, verify_recovery_successor, verify_successor,
};
use om_core::crypto::cbor::decode;
use om_core::crypto::sig::{ROLE_RECOVERY, ds_sig};
use om_core::recovery::{LBL_REQUEST_SIG, RecoveryRequest};
use om_core::recovery_sheet::OwnerCheckpoint;
use std::collections::BTreeSet;

const RECOVERED: [u8; 16] = [0x78; 16];
const ANCHOR: u64 = 7;
const NEEDS: &str = "needs_evidence";
const INVALID: &str = "integrity_failure";

type Verdict = (&'static str, Option<&'static str>);

/// The fields of `recovery-acs-evidence` with key 4 (ADR-0230) and key 5 (ADR-0238).
#[derive(Clone)]
struct Evidence {
    segment: Vec<Vec<u8>>,
    tail: Vec<Vec<u8>>,
    head: Vec<u8>,
    credentials: Vec<Vec<u8>>,
    policy: Vec<u8>,
    dossiers: Vec<V>,
}

impl Evidence {
    fn to_bytes(&self) -> Vec<u8> {
        let list = |items: &[Vec<u8>]| array(items.iter().map(bytes));
        let mut value = map([
            (0, bytes(&self.head)),
            (1, list(&self.tail)),
            (2, list(&self.credentials)),
            (3, bytes(&self.policy)),
        ]);
        if !self.segment.is_empty() {
            value = with_field(&value, 4, Some(list(&self.segment)));
        }
        if !self.dossiers.is_empty() {
            value = with_field(&value, 5, Some(array(self.dossiers.clone())));
        }
        encode(&value)
    }

    fn with(&self, change: impl FnOnce(&mut Self)) -> Self {
        let mut changed = self.clone();
        change(&mut changed);
        changed
    }
}

fn byte_list(value: &V, key: u64) -> Option<Vec<Vec<u8>>> {
    let Some(items) = value.opt(key) else {
        return Some(vec![]);
    };
    items
        .a()
        .ok()?
        .iter()
        .map(|item| item.b().ok().map(<[u8]>::to_vec))
        .collect()
}

fn classify(pin: OwnerCheckpoint, wire: &[u8]) -> Verdict {
    walk(pin, wire).unwrap_or_else(|(outcome, reason)| (outcome, Some(reason)))
}

fn walk(pin: OwnerCheckpoint, wire: &[u8]) -> Result<Verdict, (&'static str, &'static str)> {
    let malformed = (INVALID, "malformed");
    let evidence = decode(wire).map_err(|_| malformed)?;
    let segment = byte_list(&evidence, 4).ok_or(malformed)?;
    let tail = byte_list(&evidence, 1).ok_or(malformed)?;
    if segment.len() > 56 || tail.len() > 8 {
        return Err((INVALID, "state_bound"));
    }
    let anchored = !segment.is_empty();
    let head = required_bytes(&evidence, 0).ok_or(malformed)?.to_vec();
    let wires: Vec<_> = segment.into_iter().chain(tail).chain([head]).collect();
    let states: Vec<Acs> = wires
        .iter()
        .map(|wire| signed_state(wire).map(|(state, _)| state).ok_or(malformed))
        .collect::<Result<_, _>>()?;
    if states
        .iter()
        .any(|state| state.account_id != pin.account_id)
    {
        return Err((INVALID, "account"));
    }
    let start = states
        .iter()
        .position(|state| state.generation == pin.generation)
        .filter(|at| !anchored || *at == 0)
        .ok_or((NEEDS, "checkpoint_missing"))?;
    if states[start].hash() != pin.acs_hash {
        return Err((INVALID, "checkpoint_conflict"));
    }
    let distinct: BTreeSet<_> = states.iter().map(Acs::hash).collect();
    if distinct.len() != states.len() {
        return Err((INVALID, "duplicate_state"));
    }

    let credentials = byte_list(&evidence, 2).ok_or(malformed)?;
    let mut missing: BTreeSet<_> = states
        .iter()
        .flat_map(|state| state.credentials.iter().map(|(_, hash)| *hash))
        .collect();
    for raw in &credentials {
        let credential = Credential::from_body(raw).map_err(|_| malformed)?;
        // Taking each reference once refuses an unreferenced and a repeated body alike.
        if credential.body() != *raw || !missing.remove(&credential.hash()) {
            return Err((INVALID, "credential_extra"));
        }
    }
    if !missing.is_empty() {
        return Err((NEEDS, "credential_missing"));
    }
    let policy = RecoveryPolicy::from_body(required_bytes(&evidence, 3).ok_or(malformed)?)
        .map_err(|_| malformed)?;
    if states.last().unwrap().recovery_commitment != Some(policy.hash()) {
        return Err((INVALID, "policy_mismatch"));
    }

    let dossiers = evidence.opt(5).map_or(&[][..], |v| v.a().unwrap());
    for at in start + 1..states.len() {
        let (parent, child) = (&states[at - 1], &states[at]);
        if child.generation != parent.generation + 1 {
            return Err((NEEDS, "state_missing"));
        }
        if child.previous != Some(parent.hash()) {
            return Err((INVALID, "broken_link"));
        }
        if has_recovery_signature(&wires[at]) {
            let dossier = dossiers
                .iter()
                .find(|item| required_bytes(item, 0) == Some(child.hash().as_slice()))
                .ok_or((NEEDS, "dossier_missing"))?;
            let policy = |key| RecoveryPolicy::from_body(required_bytes(dossier, key)?).ok();
            let checked = policy(1).zip(policy(2)).is_some_and(|(old, next)| {
                verify_recovery_successor(
                    parent,
                    &wires[at],
                    &credentials,
                    &old,
                    &next,
                    required_bytes(dossier, 3).unwrap_or_default(),
                    &RecoveryObservation {
                        elapsed_seconds: 0,
                        vetoes: &[],
                    },
                )
                .is_ok()
            });
            // ADR-0249: no positive older-sheet result, although the candidate link checks out.
            return Err(if checked {
                (NEEDS, "recovery_link")
            } else {
                (INVALID, "recovery_link_invalid")
            });
        }
        // This walk carries one unchanged policy; ADR-0242 key 6 is needed for any other.
        if child.recovery_commitment != parent.recovery_commitment
            || verify_successor(parent, &wires[at], &credentials).is_err()
        {
            return Err((INVALID, "transition_invalid"));
        }
    }
    Ok(("verified_ordinary_prefix", None))
}

/// The states a writer stores for a chain from the anchor through the head, and the status it may show.
fn plan(chain: &[Vec<u8>], acknowledged: bool, recovered: bool) -> (Value, usize) {
    let (_, earlier) = chain.split_last().unwrap();
    let mut boundary = earlier.len().saturating_sub(8);
    let tail = earlier.len() - boundary;
    let reaches_anchor = boundary + tail < 65 && boundary <= 56;
    if !reaches_anchor {
        boundary = 0;
    }
    let status = match (reaches_anchor && !recovered, acknowledged) {
        (false, _) => Some("needs_new_safety_code"),
        (true, true) => Some("on"),
        (true, false) => None,
    };
    let value = json!({"segment": boundary, "tail": tail, "head": 1, "status": status});
    (value, boundary)
}

struct Chain {
    fixture: Fixture,
    states: Vec<Acs>,
    wires: Vec<Vec<u8>>,
}

impl Chain {
    fn new() -> Self {
        let fixture = Fixture::new();
        let mut state = fixture.parent.clone();
        state.generation = ANCHOR;
        state.previous = Some([0x44; 32]);
        state.recovery_commitment = Some(fixture.current_policy.hash());
        state.messaging = [TARGET].into();
        state.credentials.push((TARGET, fixture.target.hash()));
        let (mut states, mut wires): (Vec<Acs>, Vec<_>) = (vec![], vec![]);
        for epoch in 1..=66 {
            if let Some(parent) = states.last() {
                state.generation += 1;
                state.previous = Some(parent.hash());
            }
            if epoch == 3 {
                state.messaging.clear();
                state.revoked = [TARGET].into();
                state.credentials.pop();
            }
            state.key_epochs = vec![(ORIGIN, epoch)];
            wires.push(controller_signed(&fixture, &state, epoch as u8));
            states.push(state.clone());
        }
        Self {
            fixture,
            states,
            wires,
        }
    }
}

fn controller_signed(f: &Fixture, state: &Acs, randomness: u8) -> Vec<u8> {
    let body = state.body();
    let entry = vote(&f.origin_key, ROLE_CONTROLLER, &ORIGIN, &body, randomness);
    sig::envelope(body, vec![entry])
}

#[test]
fn rk2_04_anchored_chain_mutations_and_writer_limit() {
    let golden = vector("RK2-04");
    let Chain {
        fixture: f,
        states,
        wires,
    } = Chain::new();
    let active = f.credentials();
    let mut everyone = active.clone();
    everyone.push(f.target.body());
    let recovered_credential = Credential {
        device_id: RECOVERED,
        account_id: ACCOUNT,
        signing_pk: signer(0x85).public(),
        ik: x25519_pub(&[0x95; 32]),
        capabilities: Default::default(),
    };
    let evidence = |boundary: usize, tail: usize, head: usize, credentials: &[Vec<u8>]| Evidence {
        segment: wires[..boundary].to_vec(),
        tail: wires[tail..head].to_vec(),
        head: wires[head].clone(),
        credentials: credentials.to_vec(),
        policy: f.current_policy.body(),
        dossiers: vec![],
    };
    let pin = checkpoint(&states[0]);
    let base = evidence(2, 2, 10, &everyone);
    let mut flipped = pin;
    flipped.acs_hash[31] ^= 1;

    let mut other_anchor = states[0].clone();
    other_anchor.key_epochs[0].1 = 99;
    let other_anchor = controller_signed(&f, &other_anchor, 99);

    let mut other_epoch = states[5].clone();
    other_epoch.key_epochs[0].1 = 98;
    let old_votes = decode(&wires[5]).unwrap();
    let old_votes = old_votes.get(2).unwrap().a().unwrap().to_vec();
    let other_epoch = sig::envelope(other_epoch.body(), old_votes);

    let root = RecoveryRoot::from_bytes(ROOT);
    let next = RecoveryPolicy::default_for(root.auth_public_key(EPOCH + 1), EPOCH + 1);
    let parent = &states[9];
    let mut child = parent.clone();
    child.generation += 1;
    child.previous = Some(parent.hash());
    child.control = [RECOVERED].into();
    child.revoked = [ORIGIN, SELECTED, TARGET].into();
    child.credentials = vec![(RECOVERED, recovered_credential.hash())];
    child.key_epochs.clear();
    child.recovery_commitment = Some(next.hash());
    let recovery_vote = vote(&f.current_key, ROLE_RECOVERY, &ACCOUNT, &child.body(), 102);
    let dossier = |epoch| {
        let body = RecoveryRequest {
            account_id: ACCOUNT,
            recovery_epoch: epoch,
            new_device_id: RECOVERED,
            new_device_credential: recovered_credential.hash(),
            parent_state_hash: parent.hash(),
            request_nonce: [0x79; 16],
        }
        .body();
        let input = ds_sig(LBL_REQUEST_SIG, PROFILE_V1, ROLE_RECOVERY, &ACCOUNT, &body);
        let signature = f.current_key.sign_with(&input, [101; 32]);
        let entry = sig::signature_entry(&ACCOUNT, PROFILE_V1, ROLE_RECOVERY, signature);
        vec![map([
            (0, bytes(child.hash())),
            (1, bytes(f.current_policy.body())),
            (2, bytes(next.body())),
            (3, bytes(sig::envelope(body, vec![entry]))),
        ])]
    };
    let mut with_recovered = everyone.clone();
    with_recovered.push(recovered_credential.body());
    let crossing = Evidence {
        head: sig::envelope(child.body(), vec![recovery_vote]),
        credentials: with_recovered,
        policy: next.body(),
        dossiers: dossier(EPOCH),
        ..base.clone()
    };
    let fabricated =
        sig::signature_entry(&ACCOUNT, PROFILE_V1, ROLE_RECOVERY, vec![0; sig::SIG_LEN]);
    let fabricated = sig::envelope(child.body(), vec![fabricated]);

    assert_eq!(hex(&base.to_bytes()), golden["evidence"]);
    assert_eq!(hex(&crossing.to_bytes()), golden["recovery_evidence"]);

    let cases = [
        ("valid", pin, base.clone()),
        (
            "anchor_inside_tail",
            checkpoint(&states[5]),
            evidence(0, 2, 10, &active),
        ),
        ("sheet_anchor_hash_changed", flipped, base.clone()),
        (
            "carried_anchor_state_replaced",
            pin,
            base.with(|e| e.segment[0] = other_anchor),
        ),
        ("segment_absent", pin, evidence(0, 2, 10, &active)),
        (
            "anchor_state_missing",
            pin,
            base.with(|e| drop(e.segment.remove(0))),
        ),
        (
            "segment_interior_state_missing",
            pin,
            base.with(|e| drop(e.segment.remove(1))),
        ),
        (
            "tail_interior_state_missing",
            pin,
            base.with(|e| drop(e.tail.remove(3))),
        ),
        (
            "duplicate_state",
            pin,
            base.with(|e| e.segment.push(wires[1].clone())),
        ),
        (
            "segment_only_credential_missing",
            pin,
            base.with(|e| drop(e.credentials.remove(2))),
        ),
        (
            "extra_credential",
            pin,
            base.with(|e| e.credentials.push(recovered_credential.body())),
        ),
        (
            "duplicate_credential",
            pin,
            base.with(|e| e.credentials.push(f.target.body())),
        ),
        (
            "head_policy_epoch_changed",
            pin,
            base.with(|e| e.policy = next.body()),
        ),
        (
            "interior_key_epoch_changed",
            pin,
            base.with(|e| e.tail[3] = other_epoch),
        ),
        ("recovery_link", pin, crossing.clone()),
        (
            "recovery_link_without_dossier",
            pin,
            crossing.with(|e| e.dossiers.clear()),
        ),
        (
            "recovery_link_after_missing_state",
            pin,
            crossing.with(|e| drop(e.segment.remove(1))),
        ),
        (
            "recovery_request_epoch_changed",
            pin,
            crossing.with(|e| e.dossiers = dossier(EPOCH + 1)),
        ),
        (
            "fabricated_recovery_signature",
            pin,
            crossing.with(|e| e.head = fabricated),
        ),
        ("window_of_65_states", pin, evidence(56, 56, 64, &everyone)),
        ("window_of_66_states", pin, evidence(57, 57, 65, &everyone)),
        (
            "window_of_66_states_as_written",
            pin,
            evidence(0, 57, 65, &active),
        ),
    ];
    let expected = golden["reader"].as_object().unwrap();
    assert_eq!(cases.len(), expected.len());
    for (name, pin, value) in cases {
        let wire = value.to_bytes();
        let (outcome, reason) = classify(pin, &wire);
        check_bytes(&expected[name], &wire, outcome);
        assert_eq!(expected[name]["checkpoint"], hex(&pin.to_bytes()), "{name}");
        assert_eq!(expected[name]["reason"], json!(reason), "{name}");
    }
    // ADR-0230 names another outcome for exactly the case where a fully checked recovery link ends the walk.
    for (name, case) in expected {
        let older = case["adr_0230_outcome"] == "saved_sheet_older_than_recovery";
        assert_eq!(older, case["reason"] == "recovery_link", "{name}");
    }

    for case in golden["writer"].as_array().unwrap() {
        let count = case["states"].as_u64().unwrap() as usize;
        let acknowledged = case["acknowledged"].as_bool().unwrap_or(true);
        let recovered = case["recovered"].as_bool().unwrap_or(false);
        let (written, boundary) = plan(&wires[..count], acknowledged, recovered);
        for (field, value) in written.as_object().unwrap() {
            assert_eq!(case[field], *value, "{count} {field}");
        }
        // Whatever the writer calls "on" is a record the reader can follow from the anchor.
        if written["status"] == "on" {
            let head = count - 1;
            let tail = head.saturating_sub(8);
            let used: BTreeSet<_> = states[..boundary]
                .iter()
                .chain(&states[tail..=head])
                .flat_map(|state| state.credentials.iter().map(|(_, hash)| *hash))
                .collect();
            let needed = if used.contains(&f.target.hash()) {
                &everyone
            } else {
                &active
            };
            let wire = evidence(boundary, tail, head, needed).to_bytes();
            assert_eq!(classify(pin, &wire).0, "verified_ordinary_prefix");
        }
    }
}
