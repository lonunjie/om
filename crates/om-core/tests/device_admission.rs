// SPDX-License-Identifier: MPL-2.0
//! One Beacon for one person's devices (ADR-0377): the new device asks with the hash of a secret it made, the Beacon
//! admits it before the account gains the device, and the admission ends when the account no longer lists the device.

mod common;

use common::confirmation as nonce;
use om_core::api::*;
use om_core::host::NetError;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

const HASH: [u8; 32] = [0xa7; 32];
fn hash_hex() -> String {
    HASH.iter().map(|b| format!("{b:02x}")).collect()
}

struct World {
    net: LoopbackNetwork,
    laptop: Runtime,
    phone: Runtime,
    l: ProfileExecutionContext,
    p: ProfileExecutionContext,
}

impl World {
    fn new() -> World {
        let net = LoopbackNetwork::default();
        let mut laptop = Runtime::new("laptop-adm", &net);
        let mut phone = Runtime::new("phone-adm", &net);
        let l = common::create_profile(&mut laptop, "p-l", "Alice");
        let p = phone.open("p-p");
        World {
            net,
            laptop,
            phone,
            l,
            p,
        }
    }

    fn settle(&mut self) {
        settle_all(&mut [(&mut self.laptop, &self.l), (&mut self.phone, &self.p)]);
    }

    fn offer(&mut self, op: &str) -> String {
        self.laptop
            .dispatch(&self.l, op, IntentBody::OfferDeviceLink);
        self.laptop.flush_net(&self.l);
        self.laptop
            .query::<Option<LinkOfferView>>(Query::GetLinkOffer {
                ctx: self.l.clone(),
                operation_id: op.into(),
            })
            .expect("an offer")
            .link
    }

    /// Another request from the phone's DeviceID: a second install drawing the same test randomness.
    fn ask_as_the_same_device(&mut self, admission_hash: Option<String>) -> LinkRequestView {
        // Sorts before "offer": the two requests share an id, and the approval takes the first one it finds.
        let link = self.offer("another-offer");
        let mut twin = Runtime::new("phone-adm", &self.net);
        let t = twin.open("p-p");
        twin.dispatch(
            &t,
            "ask",
            IntentBody::RequestDeviceLink {
                link,
                admission_hash,
            },
        );
        // Not until all is quiet: a Beacon that cannot be reached is asked again and again.
        for _ in 0..6 {
            twin.pump(&t);
            self.laptop.pump(&self.l);
        }
        let mut asked = self.requests();
        assert_eq!(asked.len(), 1, "the newer link replaced the first");
        asked.remove(0)
    }

    fn ask(&mut self, admission_hash: Option<String>) -> LinkRequestView {
        let link = self.offer("offer");
        self.phone.dispatch(
            &self.p,
            "ask",
            IntentBody::RequestDeviceLink {
                link,
                admission_hash,
            },
        );
        self.settle();
        self.requests().remove(0)
    }

    fn requests(&self) -> Vec<LinkRequestView> {
        self.laptop
            .query::<DevicesView>(Query::GetDevices {
                ctx: self.l.clone(),
            })
            .link_requests
    }

    fn devices(&self) -> Vec<DeviceSummary> {
        self.laptop
            .query::<DevicesView>(Query::GetDevices {
                ctx: self.l.clone(),
            })
            .devices
    }

    fn approve(&mut self, request_id: &str, op: &str) -> Option<OutcomeClass> {
        let confirmation = nonce(&mut self.laptop, &self.l, "ApproveDeviceLink", request_id);
        self.laptop.dispatch(
            &self.l,
            op,
            IntentBody::ApproveDeviceLink {
                request_id: request_id.into(),
                confirmation,
            },
        );
        self.laptop.outcome(&self.l, op)
    }

    fn known(&self) -> serde_json::Value {
        common::app_state(&self.laptop, &self.l)["deviceAdmissions"].clone()
    }
}

#[test]
fn the_beacon_admits_the_new_device_before_the_account_gains_it() {
    let mut w = World::new();
    let r = w.ask(Some(hash_hex()));
    assert!(r.shares_beacon, "the person is told what they approve");
    assert!(w.net.device_admissions().is_empty(), "asking admits nobody");

    assert_eq!(
        w.approve(&r.request_id, "ok"),
        Some(OutcomeClass::PendingNetwork)
    );
    assert_eq!(w.devices().len(), 1, "not before the Beacon has said yes");
    // A second tap while the Beacon is asked changes nothing.
    assert!(matches!(
        w.approve(&r.request_id, "again"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    ));
    w.settle();
    assert_eq!(w.laptop.outcome(&w.l, "ok"), Some(OutcomeClass::Committed));
    assert_eq!(w.net.device_admissions(), vec![HASH.to_vec()]);
    assert_eq!(w.devices().len(), 2);
}

#[test]
fn a_device_with_its_own_beacon_is_linked_as_before() {
    let mut w = World::new();
    let r = w.ask(None);
    assert!(!r.shares_beacon);
    assert_eq!(
        w.approve(&r.request_id, "ok"),
        Some(OutcomeClass::Committed)
    );
    w.settle();
    assert!(w.net.device_admissions().is_empty());
    assert_eq!(w.devices().len(), 2);
}

#[test]
fn a_beacon_that_cannot_admit_changes_nothing_and_the_request_stays_open() {
    for (error, said) in [
        (NetError::NotFound, RejectReason::BeaconTooOld), // an older Beacon: update it first
        (
            NetError::Rejected {
                reason: RejectReason::Unauthorized,
            },
            RejectReason::NotBeaconOwner, // this device does not hold the main secret
        ),
    ] {
        let mut w = World::new();
        let r = w.ask(Some(hash_hex()));
        w.net.refuse_admissions(Some(error));
        w.approve(&r.request_id, "ok");
        w.settle();
        assert_eq!(
            w.laptop.outcome(&w.l, "ok"),
            Some(OutcomeClass::Rejected { reason: said })
        );
        assert_eq!(w.devices().len(), 1);
        assert!(w.known().is_null(), "nothing is left to clean up");
        assert_eq!(w.requests().len(), 1);
        // Put right, the same request can still be approved.
        w.net.refuse_admissions(None);
        w.approve(&r.request_id, "ok2");
        w.settle();
        assert_eq!(w.laptop.outcome(&w.l, "ok2"), Some(OutcomeClass::Committed));
        assert_eq!(w.devices().len(), 2);
    }
}

#[test]
fn an_approval_that_fails_after_the_admission_takes_it_back() {
    let mut w = World::new();
    let r = w.ask(Some(hash_hex()));
    w.approve(&r.request_id, "ok");
    // The person says no on the same screen while the Beacon is still being asked.
    w.laptop.dispatch(
        &w.l,
        "no",
        IntentBody::RejectDeviceLink {
            request_id: r.request_id.clone(),
        },
    );
    w.settle();
    w.settle();
    assert!(matches!(
        w.laptop.outcome(&w.l, "ok"),
        Some(OutcomeClass::Rejected { .. })
    ));
    assert_eq!(w.devices().len(), 1);
    assert!(w.net.device_admissions().is_empty());
    assert!(w.known().is_null());
}

#[test]
fn a_device_id_the_account_knows_is_refused_before_the_beacon_is_asked() {
    let mut w = World::new();
    let r = w.ask(None);
    w.approve(&r.request_id, "ok");
    w.settle();
    assert_eq!(w.devices().len(), 2);
    let again = w.ask_as_the_same_device(Some(hash_hex()));
    assert_eq!(
        w.approve(&again.request_id, "ok2"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
    w.settle();
    assert!(w.net.device_admissions().is_empty());
    assert!(w.known().is_null());
}

#[test]
fn an_admission_ends_with_a_failed_approval_also_when_the_account_lists_the_device() {
    let mut w = World::new();
    let r = w.ask(Some(hash_hex()));
    // The Beacon cannot be reached yet; meanwhile another request adds that DeviceID to the account.
    w.net.refuse_admissions(Some(NetError::Unavailable));
    assert_eq!(
        w.approve(&r.request_id, "first"),
        Some(OutcomeClass::PendingNetwork)
    );
    let second = w.ask_as_the_same_device(None);
    assert_eq!(
        w.approve(&second.request_id, "second"),
        Some(OutcomeClass::Committed)
    );
    w.net.refuse_admissions(None);
    for n in 0..3 {
        let later = w.laptop.clock.get() + 60 * 60 * 1000;
        w.laptop.clock.set(later);
        w.laptop
            .dispatch(&w.l, &format!("tick{n}"), IntentBody::CreateInvite);
        w.settle();
    }
    assert!(matches!(
        w.laptop.outcome(&w.l, "first"),
        Some(OutcomeClass::Rejected { .. })
    ));
    assert_eq!(w.devices().len(), 2);
    assert!(w.net.device_admissions().is_empty(), "taken back");
    assert!(w.known().is_null());
}

#[test]
fn removing_the_device_ends_its_admission_and_a_refusal_is_asked_again() {
    let mut w = World::new();
    let r = w.ask(Some(hash_hex()));
    w.approve(&r.request_id, "ok");
    w.settle();
    w.settle();
    let id = w
        .devices()
        .iter()
        .find(|d| !d.is_current)
        .unwrap()
        .id
        .clone();
    w.net.refuse_admissions(Some(NetError::Rejected {
        reason: RejectReason::Unauthorized,
    }));
    let confirmation = nonce(&mut w.laptop, &w.l, "RevokeDevice", &id);
    w.laptop.dispatch(
        &w.l,
        "revoke",
        IntentBody::RevokeDevice {
            device_id: id.clone(),
            confirmation,
        },
    );
    w.settle();
    assert_eq!(w.net.device_admissions().len(), 1);
    assert!(!w.known()[&id].is_null(), "still owed, never forgotten");

    w.net.refuse_admissions(None);
    let later = w.laptop.clock.get() + 7 * 60 * 60 * 1000;
    w.laptop.clock.set(later);
    w.laptop.dispatch(&w.l, "tick", IntentBody::CreateInvite);
    w.settle();
    assert!(w.net.device_admissions().is_empty());
    assert!(w.known().is_null());
}

#[test]
fn only_a_hash_is_taken_and_nothing_else_reaches_the_queues() {
    let mut w = World::new();
    w.laptop
        .dispatch(&w.l, "offer", IntentBody::OfferDeviceLink);
    w.laptop.flush_net(&w.l);
    let link = w
        .laptop
        .query::<Option<LinkOfferView>>(Query::GetLinkOffer {
            ctx: w.l.clone(),
            operation_id: "offer".into(),
        })
        .unwrap()
        .link;
    for bad in ["", "a7", &hash_hex().to_uppercase(), &"z".repeat(64)] {
        w.phone.dispatch(
            &w.p,
            &format!("bad{}{}", bad.len(), bad.chars().next().unwrap_or('-')),
            IntentBody::RequestDeviceLink {
                link: link.clone(),
                admission_hash: Some(bad.to_string()),
            },
        );
        assert_eq!(
            w.phone.outcome(
                &w.p,
                &format!("bad{}{}", bad.len(), bad.chars().next().unwrap_or('-'))
            ),
            Some(OutcomeClass::Rejected {
                reason: RejectReason::Invalid
            })
        );
    }
    w.phone.dispatch(
        &w.p,
        "ask",
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: Some(hash_hex()),
        },
    );
    w.settle();
    let r = w.requests().remove(0);
    w.approve(&r.request_id, "ok");
    w.settle();
    // The hash travels sealed: a relay carrying the ceremony cannot tie the two devices together by it.
    for (_, bytes) in w.net.deposit_log() {
        assert!(!bytes.windows(32).any(|x| x == HASH));
    }
}
