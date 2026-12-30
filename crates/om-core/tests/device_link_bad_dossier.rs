// SPDX-License-Identifier: MPL-2.0
//! An approval whose recovery evidence is missing, altered or repeated is refused by the new device, which adopts nothing
//! (ADR-0374). The tests set a process-global switch, so they are a test binary of their own and take
//! turns.

mod common;

use common::confirmation as nonce;
use common::recovery_world::{Fresh, adopt_via_approval, fresh, world};
use om_core::api::*;
use om_core::crypto::binding::Acs;
use om_core::runtime::{LoopbackNetwork, Runtime, TEST_LINK_DOSSIER, settle_all};
use om_core::state::ProfileState;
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

/// The approval checks for itself, whatever the offer said: a history a new device cannot check (one that no longer
/// starts at the first state) leaves the account unchanged.
#[test]
fn an_approval_the_new_device_would_refuse_changes_nothing() {
    let _turn = TURN.lock().unwrap();
    let mut w = world();
    let mut f = fresh(&w.net);
    f.begin(&w.sheet);
    adopt_via_approval(&mut w, &mut f);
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
    let before = f.app()["acsChain"].clone();
    let (out, ..) = link(&w.net, &mut f, 4);
    assert_eq!(
        out,
        Some(OutcomeClass::Rejected {
            reason: RejectReason::PolicyDenied
        })
    );
    assert_eq!(f.app()["acsChain"], before, "the account is unchanged");
}
