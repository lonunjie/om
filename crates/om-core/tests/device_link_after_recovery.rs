// SPDX-License-Identifier: MPL-2.0
//! Linking a new device to an account whose chain crosses a recovery (ADR-0190 section 3.2).

mod common;

use common::confirmation as nonce;
use common::recovery_world::{
    DELAY_MS, Fresh, World, adopt_via_approval, fresh, mono, place, world,
};
use om_core::api::*;
use om_core::crypto::binding::Acs;
use om_core::runtime::{Runtime, settle_all};
use om_core::state::{ProfileState, RecoveryRecordStatus};

/// Alice lost her devices and recovered with the code alone, after the full wait.
fn recovered_alone() -> (World, Fresh) {
    let w = world();
    let mut f = fresh(&w.net);
    f.begin(&w.sheet);
    assert_eq!(
        f.go("req", IntentBody::RequestRecovery),
        Some(OutcomeClass::Committed)
    );
    f.tick(&mono(1, 0));
    f.tick(&mono(1, DELAY_MS + 5));
    assert!(f.view().is_none(), "account recovery finished");
    (w, f)
}

/// Alice's surviving controller approved the recovery, so nobody waited.
fn recovered_with_approval() -> (World, Fresh) {
    let mut w = world();
    let mut f = fresh(&w.net);
    f.begin(&w.sheet);
    adopt_via_approval(&mut w, &mut f);
    assert!(f.view().is_none(), "account recovery finished");
    (w, f)
}

fn chain_len(rt: &Runtime, ctx: &ProfileExecutionContext) -> usize {
    rt.core.debug_app_state(ctx).unwrap()["acsChain"]
        .as_array()
        .unwrap()
        .len()
}

struct NewDevice {
    rt: Runtime,
    ctx: ProfileExecutionContext,
}

fn offer(f: &mut Fresh) -> Option<LinkOfferView> {
    f.go("enr", IntentBody::OfferDeviceLink);
    f.rt.query::<Option<LinkOfferView>>(Query::GetLinkOffer {
        ctx: f.ctx.clone(),
        operation_id: "enr".into(),
    })
}

/// The new device opens the link and asks to join.
fn ask(w: &World, f: &mut Fresh) -> NewDevice {
    let link = offer(f).expect("an offer").link;
    let mut rt = Runtime::new("phone", &w.net);
    let ctx = rt.open("p-n");
    rt.dispatch(
        &ctx,
        "ask",
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: None,
        },
    );
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut rt, &ctx)]);
    NewDevice { rt, ctx }
}

fn approve(f: &mut Fresh, n: &mut NewDevice) -> Option<OutcomeClass> {
    let pending: DevicesView = f.rt.query(Query::GetDevices { ctx: f.ctx.clone() });
    let request_id = pending.link_requests[0].request_id.clone();
    let confirmation = nonce(&mut f.rt, &f.ctx, "ApproveDeviceLink", &request_id);
    let out = f.go(
        "ok",
        IntentBody::ApproveDeviceLink {
            request_id,
            confirmation,
        },
    );
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut n.rt, &n.ctx)]);
    out
}

fn asked(n: &NewDevice) -> LinkRequestState {
    n.rt.query::<Option<LinkRequestView>>(Query::GetLinkRequest {
        ctx: n.ctx.clone(),
        operation_id: "ask".into(),
    })
    .unwrap()
    .state
}

/// The surviving controller signed the recovery, so the new device can check it with no waiting time of its own.
#[test]
fn a_device_links_after_an_approved_recovery() {
    let (w, mut f) = recovered_with_approval();
    let mut n = ask(&w, &mut f);
    assert_eq!(approve(&mut f, &mut n), Some(OutcomeClass::Committed));
    assert_eq!(chain_len(&f.rt, &f.ctx), 3);
    assert_eq!(chain_len(&n.rt, &n.ctx), 3, "the new device joined");
    assert_eq!(asked(&n), LinkRequestState::Approved);
    // It keeps the evidence, and records that it waited for nothing.
    let links = n.rt.core.debug_app_state(&n.ctx).unwrap()["recoveryLinks"].clone();
    assert_eq!(links.as_array().unwrap().len(), 1);
    assert_eq!(links[0]["elapsedSeconds"], 0);
}

/// Only the holder of the code vouched for this recovery. An empty device has no earlier trust to protect, so it credits
/// the wait like a first contact (ADR-0374 option B, ADR-0450).
#[test]
fn a_device_links_after_a_recovery_with_the_code_alone() {
    let (w, mut f) = recovered_alone();
    let mut n = ask(&w, &mut f);
    assert_eq!(approve(&mut f, &mut n), Some(OutcomeClass::Committed));
    assert_eq!(chain_len(&n.rt, &n.ctx), 3, "the new device joined");
    assert_eq!(asked(&n), LinkRequestState::Approved);
    let links = n.rt.core.debug_app_state(&n.ctx).unwrap()["recoveryLinks"].clone();
    assert_eq!(links.as_array().unwrap().len(), 1);
    assert!(links[0]["elapsedSeconds"].as_u64().unwrap() >= DELAY_MS / 1000);
    // The used code is still replaced before there is a second main device.
    assert!(code_needed_first(&f));
}

/// The credit is only for a device with nothing of an account: one waiting out its own recovery cannot join instead.
#[test]
fn a_device_waiting_out_a_recovery_cannot_join_by_link() {
    let (w, mut f) = recovered_alone();
    let link = offer(&mut f).expect("an offer").link;
    let mut waiting = fresh(&w.net);
    waiting.begin(&w.sheet);
    assert_eq!(
        waiting.go(
            "ask",
            IntentBody::RequestDeviceLink {
                link,
                admission_hash: None,
            }
        ),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
}

/// A new device can also be unable to check a chain for another reason: more recoveries than an approval carries, or, as
/// here, a history that no longer starts at the first state (ADR-0203). That is refused as early, but not blamed on the code.
#[test]
fn a_history_a_new_device_cannot_check_is_refused_for_what_it_is() {
    let (_w, mut f) = recovered_with_approval();
    let mut st = ProfileState::decode("probe".into(), &f.rt.store.records("q")).unwrap();
    let signed = st.app.acs_chain.pop().unwrap();
    let body = om_core::crypto::cbor::decode(&om_core::crypto::unhex(&signed).unwrap()).unwrap();
    let head = Acs::from_body(body.get(1).unwrap().b().unwrap()).unwrap();
    st.app.acs_checkpoint = Some(om_core::state::CheckpointRec {
        account_id: om_core::crypto::hex(&head.account_id),
        generation: head.generation,
        acs_hash: om_core::crypto::hex(&head.hash()),
    });
    st.app.acs_chain = vec![signed];
    for (key, value) in st.encode().unwrap() {
        f.rt.store.replace_record("q", &key, value);
    }
    f.ctx = f.rt.restart().remove(0);
    let before = chain_len(&f.rt, &f.ctx);
    assert!(offer(&mut f).is_none(), "no link is shown");
    assert_eq!(
        f.rt.outcome(&f.ctx, "enr"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::PolicyDenied
        })
    );
    assert_eq!(chain_len(&f.rt, &f.ctx), before, "the account is unchanged");
}

fn intent(value: serde_json::Value) -> IntentBody {
    serde_json::from_value(value).expect("controller ceremony intent")
}

fn controller_view(rt: &Runtime, ctx: &ProfileExecutionContext) -> serde_json::Value {
    let view: serde_json::Value = rt.query(Query::GetDevices { ctx: ctx.clone() });
    view["controllerChange"].clone()
}

fn confirm_change(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str) {
    let request_id = controller_view(rt, ctx)["requestId"]
        .as_str()
        .expect("controller change")
        .to_owned();
    let confirmation = nonce(rt, ctx, "ConfirmControllerChange", &request_id);
    rt.dispatch(
        ctx,
        op,
        IntentBody::ConfirmControllerChange {
            request_id,
            confirmation,
        },
    );
    assert_eq!(rt.outcome(ctx, op), Some(OutcomeClass::Committed));
}

fn record_status(rt: &Runtime, profile: &str) -> RecoveryRecordStatus {
    ProfileState::decode("probe".into(), &rt.store.records(profile))
        .unwrap()
        .app
        .recovery_record_status(0)
}

/// Alice makes a new code, sees it once and confirms that she saved it, which puts it in force.
fn replace_code(f: &mut Fresh) {
    f.rt.set_recovery_place(Some(place()));
    assert_eq!(
        f.go("replace", IntentBody::ReplaceRecoveryKey),
        Some(OutcomeClass::Committed)
    );
    let _ =
        f.rt.query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: f.ctx.clone(),
            key_operation_id: "replace".into(),
        });
    assert_eq!(
        f.go(
            "saved",
            IntentBody::ConfirmRecoveryKeyStored {
                key_operation_id: "replace".into(),
            }
        ),
        Some(OutcomeClass::Committed)
    );
}

/// Links the phone after an approved recovery.
fn linked_phone(replace_first: bool) -> (Fresh, NewDevice) {
    let (w, mut f) = recovered_with_approval();
    if replace_first {
        replace_code(&mut f);
    }
    let mut n = ask(&w, &mut f);
    assert_eq!(approve(&mut f, &mut n), Some(OutcomeClass::Committed));
    (f, n)
}

/// Alice asks to make the phone a main device.
fn offer_control(f: &mut Fresh, n: &mut NewDevice, op: &str) -> Option<OutcomeClass> {
    let st = ProfileState::decode("probe".into(), &n.rt.store.records("p-n")).unwrap();
    let device = om_core::crypto::hex(&st.device.unwrap().device_id);
    f.rt.dispatch(
        &f.ctx,
        op,
        intent(serde_json::json!({
            "kind": "OfferControllerChange", "deviceId": device, "remove": false,
        })),
    );
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut n.rt, &n.ctx)]);
    f.rt.outcome(&f.ctx, op)
}

fn controllers(rt: &Runtime, profile: &str) -> usize {
    let st = ProfileState::decode("probe".into(), &rt.store.records(profile)).unwrap();
    let chain = st.app.acs_chain.last().expect("an account state");
    let head = om_core::crypto::cbor::decode(&om_core::crypto::unhex(chain).unwrap()).unwrap();
    Acs::from_body(head.get(1).unwrap().b().unwrap())
        .unwrap()
        .control
        .len()
}

fn code_needed_first(f: &Fresh) -> bool {
    let view: serde_json::Value = f.rt.query(Query::GetDevices { ctx: f.ctx.clone() });
    view["newCodeBeforeMainDevice"].as_bool().unwrap_or(false)
}

/// With two main devices a new code needs both to sign, and no such approval exists. So a used code is replaced first:
/// the second main device is refused before anything changes (ADR-0374, amendment 2026-12-24).
#[test]
fn a_used_code_is_replaced_before_there_is_a_second_main_device() {
    let (mut f, mut n) = linked_phone(false);
    let before = chain_len(&f.rt, &f.ctx);
    assert_eq!(record_status(&f.rt, "q"), RecoveryRecordStatus::NeedsNewKey);
    assert!(code_needed_first(&f));
    assert_eq!(
        offer_control(&mut f, &mut n, "too-early"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::PolicyDenied
        })
    );
    assert!(controller_view(&f.rt, &f.ctx).is_null(), "no link is shown");
    assert_eq!(chain_len(&f.rt, &f.ctx), before, "the account is unchanged");
    assert_eq!(controllers(&f.rt, "q"), 1);
    // What the person is told to do first ends the refusal.
    replace_code(&mut f);
    assert!(!code_needed_first(&f));
}

/// Once the code was replaced, the second controller holds the new one and neither asks for another.
#[test]
fn a_second_controller_shares_the_code_that_replaced_a_used_one() {
    let (mut f, mut n) = linked_phone(true);
    assert_eq!(
        offer_control(&mut f, &mut n, "offer-control"),
        Some(OutcomeClass::Committed)
    );
    let offer = controller_view(&f.rt, &f.ctx);
    n.rt.dispatch(
        &n.ctx,
        "join-control",
        intent(serde_json::json!({ "kind": "JoinControllerChange", "link": offer["link"] })),
    );
    confirm_change(&mut n.rt, &n.ctx, "confirm-new");
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut n.rt, &n.ctx)]);
    confirm_change(&mut f.rt, &f.ctx, "confirm-old");
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut n.rt, &n.ctx)]);
    assert_eq!(controllers(&n.rt, "p-n"), 2, "the phone controls it too");
    for _ in 0..3 {
        f.rt.tick(60_000);
        n.rt.tick(60_000);
        settle_all(&mut [(&mut f.rt, &f.ctx), (&mut n.rt, &n.ctx)]);
    }
    for (rt, profile) in [(&f.rt, "q"), (&n.rt, "p-n")] {
        let status = record_status(rt, profile);
        assert!(
            !matches!(
                status,
                RecoveryRecordStatus::NeedsNewKey | RecoveryRecordStatus::Off
            ),
            "{profile}: {status:?}"
        );
    }
}
