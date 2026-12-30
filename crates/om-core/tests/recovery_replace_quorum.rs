// SPDX-License-Identifier: MPL-2.0
//! A new safety code with two main devices (ADR-0227 section 2, ADR-0236). GATED: only with `recovery-replace-quorum`.

mod common;

use common::confirmation as nonce;
use common::linked_world::{LAPTOP, PHONE, World};
use om_core::api::*;
use om_core::crypto::cbor;
use om_core::crypto::{hex, unhex};
use om_core::recovery_record::RecoveryPlace;
use om_core::state::{ProfileState, RecoveryObsRec, RecoveryObsState};

const HOUR: u64 = 3_600_000;

fn state(w: &World, who: usize) -> ProfileState {
    ProfileState::decode("probe".into(), &w.p[who].rt.store.records("p")).unwrap()
}

fn chain(w: &World, who: usize) -> Vec<String> {
    state(w, who).app.acs_chain
}

fn policy(w: &World, who: usize) -> Option<String> {
    state(w, who).app.recovery_policy
}

fn change(w: &World, who: usize) -> Option<ControllerChangeView> {
    let p = &w.p[who];
    p.rt.query::<DevicesView>(Query::GetDevices { ctx: p.ctx.clone() })
        .controller_change
}

fn run(w: &mut World, who: usize, body: IntentBody) -> Option<OutcomeClass> {
    let op = w.op();
    w.dispatch(who, &op, body);
    w.p[who].rt.outcome(&w.p[who].ctx, &op)
}

fn confirm(w: &mut World, who: usize) -> Option<OutcomeClass> {
    let request_id = change(w, who).expect("an open change").request_id;
    let p = &mut w.p[who];
    let confirmation = nonce(&mut p.rt, &p.ctx, "ConfirmControllerChange", &request_id);
    run(
        w,
        who,
        IntentBody::ConfirmControllerChange {
            request_id,
            confirmation,
        },
    )
}

fn restart(w: &mut World, who: usize) {
    w.p[who].ctx = w.p[who].rt.restart().remove(0);
}

fn refused(reason: RejectReason) -> Option<OutcomeClass> {
    Some(OutcomeClass::Rejected { reason })
}

const NEEDS_VOTE: Option<OutcomeClass> = Some(OutcomeClass::NeedsUserAction {
    action: UserActionCode::AuthorizeWithDevice,
});

/// Make a new code; returns its operation and what is shown once.
fn stage(w: &mut World) -> (String, RecoveryKeyView) {
    let op = w.op();
    w.dispatch(LAPTOP, &op, IntentBody::ReplaceRecoveryKey);
    let p = &w.p[LAPTOP];
    assert_eq!(p.rt.outcome(&p.ctx, &op), Some(OutcomeClass::Committed));
    let key =
        p.rt.query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: p.ctx.clone(),
            key_operation_id: op.clone(),
        });
    (op, key.expect("shown once"))
}

fn saved(w: &mut World, key_operation_id: &str) -> Option<OutcomeClass> {
    let key_operation_id = key_operation_id.to_string();
    run(
        w,
        LAPTOP,
        IntentBody::ConfirmRecoveryKeyStored { key_operation_id },
    )
}

/// A laptop and a phone that are both main devices, with a certified kit on each.
fn two_main_devices(label: &str) -> World {
    let mut w = World::new(label);
    w.p[LAPTOP].rt.set_recovery_place(Some(RecoveryPlace {
        host: "home.example".into(),
        port: None,
        scope: [7; 32],
    }));
    let (op, _) = stage(&mut w);
    assert_eq!(saved(&mut w, &op), Some(OutcomeClass::Committed));
    w.settle();
    w.link(PHONE);
    let device_id = w.current_device(PHONE);
    run(
        &mut w,
        LAPTOP,
        IntentBody::OfferControllerChange {
            device_id,
            remove: false,
        },
    );
    exchange(&mut w);
    w
}

/// Join, compare and confirm on both.
fn exchange(w: &mut World) {
    join(w);
    assert_eq!(confirm(w, PHONE), Some(OutcomeClass::Committed));
    w.settle();
    assert_eq!(confirm(w, LAPTOP), Some(OutcomeClass::Committed));
    for _ in 0..3 {
        w.later(60_000);
    }
}

fn join(w: &mut World) {
    w.settle();
    let link = change(w, LAPTOP).unwrap().link.expect("a link");
    assert_eq!(
        run(w, PHONE, IntentBody::JoinControllerChange { link }),
        Some(OutcomeClass::Committed)
    );
    w.settle();
}

fn offer(w: &mut World) -> Option<OutcomeClass> {
    let device_id = w.current_device(PHONE);
    let out = run(
        w,
        LAPTOP,
        IntentBody::OfferRecoveryReplacement { device_id },
    );
    w.settle();
    out
}

/// A stored new code with the exchange open and joined.
fn joined(w: &mut World) {
    let (op, _) = stage(w);
    assert_eq!(saved(w, &op), NEEDS_VOTE);
    offer(w);
    join(w);
}

#[test]
fn two_main_devices_replace_the_code_and_both_hold_the_new_kit() {
    let mut w = two_main_devices("op3-both");
    let before = chain(&w, LAPTOP);
    let old_policy = policy(&w, LAPTOP);
    let old_kit = state(&w, LAPTOP).app.recovery_kit;
    assert_eq!(chain(&w, PHONE), before);

    let (op, key) = stage(&mut w);
    // Nobody is asked before the code is stored, and storing it changes nothing by itself.
    assert_eq!(offer(&mut w), refused(RejectReason::NotFound));
    assert_eq!(saved(&mut w, &op), NEEDS_VOTE);
    assert_eq!(
        (chain(&w, LAPTOP), policy(&w, LAPTOP)),
        (before.clone(), old_policy.clone())
    );
    assert_eq!(offer(&mut w), Some(OutcomeClass::PendingNetwork));
    join(&mut w);

    let (host, guest) = (change(&w, LAPTOP).unwrap(), change(&w, PHONE).unwrap());
    assert_eq!(host.verification_code, guest.verification_code);
    assert!(guest.verification_code.is_some() && !guest.waiting);
    let shown = guest.replace_code.expect("what is decided");
    assert_eq!(shown.epoch, shown.parent_epoch + 1);
    assert_eq!(host.replace_code, Some(shown));
    // The origin cannot go first.
    assert_eq!(confirm(&mut w, LAPTOP), refused(RejectReason::StaleState));

    restart(&mut w, PHONE);
    assert_eq!(confirm(&mut w, PHONE), Some(OutcomeClass::Committed));
    w.settle();
    assert_eq!(chain(&w, LAPTOP), before, "one vote changes nothing");
    assert_eq!(chain(&w, PHONE), before);
    restart(&mut w, LAPTOP);
    assert_eq!(confirm(&mut w, LAPTOP), Some(OutcomeClass::Committed));
    for _ in 0..3 {
        w.later(60_000);
    }

    let (a, b) = (state(&w, LAPTOP).app, state(&w, PHONE).app);
    assert_eq!(a.acs_chain.len(), before.len() + 1);
    assert_eq!(a.acs_chain, b.acs_chain);
    assert!(a.recovery_policy.is_some() && a.recovery_policy == b.recovery_policy);
    assert_ne!(a.recovery_policy, old_policy);
    assert!(a.recovery_kit.is_some() && a.recovery_kit == b.recovery_kit);
    assert!(a.recovery_kit != old_kit, "a new kit");
    assert!(a.pending_recovery.is_none() && a.controller_change.is_none());
    let signed = cbor::decode(&unhex(a.acs_chain.last().unwrap()).unwrap()).unwrap();
    assert_eq!(signed.get(2).unwrap().a().unwrap().len(), 2, "two votes");
    let status: RecoveryStatusView = w.p[LAPTOP].rt.query(Query::GetRecoveryStatus {
        ctx: w.p[LAPTOP].ctx.clone(),
    });
    assert_eq!(status.record, Some(RecoveryRecordCode::Ready));
    let _ = key;
}

#[test]
fn the_other_device_never_holds_the_code_or_the_kit_during_the_exchange() {
    let mut w = two_main_devices("op3-secret");
    let old_kit = state(&w, PHONE).app.recovery_kit;
    joined(&mut w);
    let pending = state(&w, LAPTOP).app.pending_recovery.unwrap();
    let new_kit = pending.kit.unwrap();
    let phone = state(&w, PHONE).app;
    assert!(phone.recovery_kit == old_kit);
    let held = serde_json::to_string(&phone.controller_change).unwrap();
    // The capabilities and keys of the new kit are its 32-byte strings.
    let kit = cbor::decode(&unhex(&new_kit).unwrap()).unwrap();
    for k in 5..=8 {
        let secret = hex(kit.get(k).unwrap().b().unwrap());
        assert!(!held.contains(&secret), "kit field {k}");
    }
}

#[test]
fn a_cancelled_or_expired_exchange_changes_nothing_and_can_be_tried_again() {
    let mut w = two_main_devices("op3-retry");
    let before = chain(&w, LAPTOP);
    joined(&mut w);
    let request_id = change(&w, LAPTOP).unwrap().request_id;
    assert_eq!(
        run(
            &mut w,
            LAPTOP,
            IntentBody::CancelControllerChange { request_id }
        ),
        Some(OutcomeClass::Committed)
    );
    // The phone votes after the laptop gave up: nothing comes of it.
    assert_eq!(confirm(&mut w, PHONE), Some(OutcomeClass::Committed));
    w.later(6 * 60_000);
    assert_eq!(
        (chain(&w, LAPTOP), chain(&w, PHONE)),
        (before.clone(), before.clone())
    );
    assert!(change(&w, PHONE).is_none());

    // The stored code is still staged, so the person does not write another one down.
    assert_eq!(offer(&mut w), Some(OutcomeClass::PendingNetwork));
    exchange(&mut w);
    assert_eq!(chain(&w, LAPTOP).len(), before.len() + 1);
    assert_eq!(chain(&w, LAPTOP), chain(&w, PHONE));
}

#[test]
fn a_new_code_is_not_staged_under_an_open_vote() {
    let mut w = two_main_devices("op3-swap");
    joined(&mut w);
    assert_eq!(
        run(&mut w, LAPTOP, IntentBody::ReplaceRecoveryKey),
        refused(RejectReason::Conflict)
    );
}

#[test]
fn a_changed_account_ends_the_exchange_and_the_staged_code() {
    let mut w = two_main_devices("op3-stale");
    joined(&mut w);
    assert_eq!(confirm(&mut w, PHONE), Some(OutcomeClass::Committed));
    w.settle();
    let p = &mut w.p[LAPTOP];
    let (_, step) = p.rt.core.debug_link_messaging_device(&p.ctx).unwrap();
    p.rt.settle(&step);
    let moved = chain(&w, LAPTOP);
    assert!(change(&w, LAPTOP).is_none());
    assert_eq!(offer(&mut w), refused(RejectReason::StaleState));
    assert!(state(&w, LAPTOP).app.pending_recovery.is_none());
    assert_eq!(chain(&w, LAPTOP), moved);
}

#[test]
fn an_open_recovery_request_stops_every_step() {
    let mut w = two_main_devices("op3-request");
    let before = chain(&w, LAPTOP);
    joined(&mut w);
    for who in [LAPTOP, PHONE] {
        waiting_request(&mut w, who);
    }
    assert_eq!(confirm(&mut w, PHONE), refused(RejectReason::Conflict));
    assert_eq!(
        run(&mut w, LAPTOP, IntentBody::ReplaceRecoveryKey),
        refused(RejectReason::Conflict)
    );
    w.later(HOUR);
    assert_eq!(
        (chain(&w, LAPTOP), chain(&w, PHONE)),
        (before.clone(), before)
    );
}

/// Put a waiting request in the stored state, as a delivered one leaves it.
fn waiting_request(w: &mut World, who: usize) {
    let mut st = state(w, who);
    st.app.recovery_requests.insert(
        "ab".repeat(32),
        RecoveryObsRec {
            digest: "ab".repeat(32),
            request: String::new(),
            first_seen_ms: 0,
            boot_session: String::new(),
            last_mono_ms: 0,
            credited_ms: 0,
            vetoes: vec![],
            own_veto: false,
            veto_homes: vec![],
            successor: None,
            state: RecoveryObsState::Waiting,
        },
    );
    for (key, value) in st.encode().unwrap() {
        w.p[who].rt.store.replace_record("p", &key, value);
    }
    restart(w, who);
}

#[test]
fn a_single_main_device_still_needs_nobody() {
    let mut w = World::new("op3-single");
    let (op, _) = stage(&mut w);
    assert_eq!(saved(&mut w, &op), Some(OutcomeClass::Committed));
}
