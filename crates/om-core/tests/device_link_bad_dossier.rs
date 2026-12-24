// SPDX-License-Identifier: MPL-2.0
//! An approval whose recovery evidence is missing, altered or repeated is refused by the new device, which adopts nothing
//! (ADR-0374). The tests set a process-global switch, so they are a test binary of their own and take
//! turns.

mod common;

use common::confirmation as nonce;
use common::recovery_world::{DELAY_MS, Fresh, adopt_via_approval, fresh, mono, world};
use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, TEST_LINK_DOSSIER, settle_all};
use std::sync::Mutex;
use std::sync::atomic::Ordering;

static TURN: Mutex<()> = Mutex::new(());

/// Links a phone to `f` with the switch at `fault`; the outcome of the approval, and the phone.
fn link(
    net: &LoopbackNetwork,
    f: &mut Fresh,
    fault: u8,
) -> (Option<OutcomeClass>, Runtime, ProfileExecutionContext) {
    TEST_LINK_DOSSIER.store(fault, Ordering::SeqCst);
    f.go("enr", IntentBody::OfferDeviceLink);
    let link =
        f.rt.query::<Option<LinkOfferView>>(Query::GetLinkOffer {
            ctx: f.ctx.clone(),
            operation_id: "enr".into(),
        })
        .unwrap()
        .link;
    let mut phone = Runtime::new("phone-bd", net);
    let n = phone.open("p-n");
    phone.dispatch(
        &n,
        "ask",
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: None,
        },
    );
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut phone, &n)]);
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
    TEST_LINK_DOSSIER.store(0, Ordering::SeqCst);
    settle_all(&mut [(&mut f.rt, &f.ctx), (&mut phone, &n)]);
    let st = phone.core.debug_app_state(&n).unwrap();
    assert!(st["acsChain"].as_array().unwrap().is_empty(), "{fault}");
    assert!(
        st["recoveryLinks"].as_array().unwrap().is_empty(),
        "{fault}"
    );
    (out, phone, n)
}

#[test]
fn an_approval_with_bad_recovery_evidence_adopts_nothing() {
    let _turn = TURN.lock().unwrap();
    for fault in [1, 2, 3] {
        let mut w = world();
        let mut f = fresh(&w.net);
        f.begin(&w.sheet);
        adopt_via_approval(&mut w, &mut f);
        assert!(f.view().is_none(), "account recovery finished");
        let (out, phone, n) = link(&w.net, &mut f, fault);
        assert_eq!(out, Some(OutcomeClass::Committed), "{fault}");
        let asked: LinkRequestView = phone
            .query::<Option<LinkRequestView>>(Query::GetLinkRequest {
                ctx: n,
                operation_id: "ask".into(),
            })
            .unwrap();
        assert_eq!(asked.state, LinkRequestState::Rejected, "{fault}");
    }
}

/// The approval checks for itself, whatever the offer said: a recovery with the code alone leaves the account unchanged.
#[test]
fn an_approval_the_new_device_would_refuse_changes_nothing() {
    let _turn = TURN.lock().unwrap();
    let w = world();
    let mut f = fresh(&w.net);
    f.begin(&w.sheet);
    f.go("req", IntentBody::RequestRecovery);
    f.tick(&mono(1, 0));
    f.tick(&mono(1, DELAY_MS + 5));
    assert!(f.view().is_none(), "account recovery finished");
    let before = f.app()["acsChain"].clone();
    let (out, ..) = link(&w.net, &mut f, 4);
    assert_eq!(
        out,
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Unsupported
        })
    );
    assert_eq!(f.app()["acsChain"], before, "the account is unchanged");
}
