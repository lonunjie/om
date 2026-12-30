// SPDX-License-Identifier: MPL-2.0
//! The second written code under Maximum Privacy (ADR-0230, ADR-0443): two codes made and confirmed, the contact list
//! sealed under the second, recovery with and without it, and a safety-code holder who rewrites the record.

mod common;

use common::recovery_world::{Fresh, SCOPE, World, fresh, mono, world};
use om_core::api::*;
use om_core::recovery_record::{self as rr, Plain, RecordKeys, Relationships};
use om_core::recovery_sheet::{self as sheet, Parsed};
use om_core::runtime::settle_all;

struct Codes {
    safety: String,
    contacts: String,
}

fn parsed(text: &str) -> sheet::Sheet {
    match sheet::parse(text).expect("sheet") {
        Parsed::Sheet(s) => s,
        Parsed::Legacy(_) => panic!("legacy"),
    }
}

fn keys(codes: &Codes) -> RecordKeys {
    RecordKeys::derive(parsed(&codes.safety).root().expect("root"), &SCOPE)
}

fn confirm(w: &mut World, op: &str, body: IntentBody) -> Option<OutcomeClass> {
    w.alice.dispatch(&w.a, op, body);
    settle_all(&mut [(&mut w.alice, &w.a), (&mut w.bob, &w.b)]);
    w.alice.outcome(&w.a, op)
}

fn choose_level(w: &mut World, op: &str, policy: PrivacyPolicyLevel, target: &str) {
    let confirmation = common::confirmation(&mut w.alice, &w.a, "ChangePrivacyPolicy", target);
    assert_eq!(
        confirm(
            w,
            op,
            IntentBody::ChangePrivacyPolicy {
                policy,
                confirmation
            }
        ),
        Some(OutcomeClass::Committed)
    );
}

fn staged(w: &mut World, op: &str) -> RecoveryKeyView {
    w.alice.dispatch(&w.a, op, IntentBody::ReplaceRecoveryKey);
    w.alice.flush_net(&w.a);
    w.alice
        .query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: w.a.clone(),
            key_operation_id: op.into(),
        })
        .expect("the new codes")
}

/// A code made under Maximum Privacy waits 7 days (ADR-0449).
const WAIT_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// Maximum Privacy, then a new pair of codes, both confirmed.
fn with_two_codes(w: &mut World) -> Codes {
    choose_level(w, "max", PrivacyPolicyLevel::Maximum, "maximum");
    let key = staged(w, "two");
    let codes = Codes {
        safety: key.sheet.expect("safety code"),
        contacts: key.relationship_sheet.expect("relationship code"),
    };
    let id = "two".to_string();
    assert_eq!(
        confirm(
            w,
            "c1",
            IntentBody::ConfirmRecoveryKeyStored {
                key_operation_id: id.clone()
            }
        ),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        confirm(
            w,
            "c2",
            IntentBody::ConfirmRelationshipCodeStored {
                key_operation_id: id
            }
        ),
        Some(OutcomeClass::Committed)
    );
    codes
}

/// The second code of another pair made by the same account: never confirmed, so never in force.
fn older_pair_code(w: &mut World) -> String {
    let key = staged(w, "unconfirmed");
    key.relationship_sheet.expect("relationship code")
}

fn record(w: &World, keys: &RecordKeys) -> rr::RecoveryRecord {
    let (_, env) = w
        .net
        .recovery_record(&keys.locator)
        .expect("a saved record");
    match rr::open(keys, &SCOPE, &env).expect("opens") {
        Plain::Record(r) => *r,
        _ => panic!("a record"),
    }
}

fn contacts_in(w: &World, codes: &Codes) -> Option<usize> {
    let r = record(w, &keys(codes));
    let Relationships::Sealed(layer) = &r.relationships else {
        return None;
    };
    let key = *parsed(&codes.contacts)
        .relationship_key()
        .expect("second key");
    Some(
        rr::open_snapshot_layer(&key, &SCOPE, r.generation, layer)
            .expect("the second code opens the list")
            .entries
            .len(),
    )
}

fn begin(f: &mut Fresh, safety: &str, contacts: Option<&str>) -> Option<OutcomeClass> {
    f.go(
        "begin",
        IntentBody::BeginRecovery {
            recovery_key: safety.into(),
            home: String::new(),
            place: None,
            relationship_code: contacts.map(str::to_string),
        },
    )
}

fn finish(w: &mut World, f: &mut Fresh) {
    assert_eq!(
        f.go("req", IntentBody::RequestRecovery),
        Some(OutcomeClass::Committed)
    );
    settle_all(&mut [(&mut w.bob, &w.b)]);
    f.tick(&mono(1, 0));
    f.tick(&mono(1, WAIT_MS + 5));
    assert!(f.view().is_none(), "account recovery finished");
}

fn status(f: &Fresh) -> RecoveryStatusView {
    f.rt.query(Query::GetRecoveryStatus { ctx: f.ctx.clone() })
}

fn restored(f: &Fresh) -> usize {
    f.rt.query::<Vec<ReconnectContactView>>(Query::GetRelationshipRestore { ctx: f.ctx.clone() })
        .len()
}

/// The record at the Home for the recovered account, after its writes have gone out.
fn settle_new_record(f: &mut Fresh) {
    for _ in 0..4 {
        f.rt.flush_net(&f.ctx);
    }
}

fn add(f: &mut Fresh, op: &str, code: &str) -> Option<OutcomeClass> {
    f.go(op, IntentBody::AddRelationshipCode { code: code.into() })
}

const INVALID: Option<OutcomeClass> = Some(OutcomeClass::Rejected {
    reason: RejectReason::Invalid,
});

#[test]
fn below_maximum_privacy_there_is_one_code_and_the_list_is_readable_with_it() {
    let mut w = world();
    let key = staged(&mut w, "one");
    assert!(key.relationship_sheet.is_none());
    assert_eq!(
        confirm(
            &mut w,
            "c",
            IntentBody::ConfirmRecoveryKeyStored {
                key_operation_id: "one".into()
            }
        ),
        Some(OutcomeClass::Committed)
    );
    let codes = Codes {
        safety: key.sheet.unwrap(),
        contacts: String::new(),
    };
    assert!(matches!(
        record(&w, &keys(&codes)).relationships,
        Relationships::Plain(s) if s.entries.len() == 1
    ));
}

#[test]
fn both_codes_are_confirmed_before_either_is_in_force() {
    let mut w = world();
    choose_level(&mut w, "max", PrivacyPolicyLevel::Maximum, "maximum");
    let before = w.alice.core.debug_app_state(&w.a).unwrap()["recoveryPolicy"].clone();
    let key = staged(&mut w, "two");
    assert!(!key.safety_confirmed);
    let second = IntentBody::ConfirmRelationshipCodeStored {
        key_operation_id: "two".into(),
    };
    // The second code cannot be confirmed first.
    assert_eq!(
        confirm(&mut w, "early", second.clone()),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    assert_eq!(
        confirm(
            &mut w,
            "c1",
            IntentBody::ConfirmRecoveryKeyStored {
                key_operation_id: "two".into()
            }
        ),
        Some(OutcomeClass::Committed)
    );
    // Nothing changed yet, and both codes are still there after a restart.
    w.alice.restart();
    w.a = w.alice.open("p-a");
    let app = w.alice.core.debug_app_state(&w.a).unwrap();
    assert_eq!(app["recoveryPolicy"], before);
    let again = w
        .alice
        .query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: w.a.clone(),
            key_operation_id: "two".into(),
        })
        .expect("still shown");
    assert!(again.safety_confirmed && again.relationship_sheet.is_some());
    assert_eq!(confirm(&mut w, "c2", second), Some(OutcomeClass::Committed));
    let app = w.alice.core.debug_app_state(&w.a).unwrap();
    assert_ne!(app["recoveryPolicy"], before);
    assert_eq!(app["relationshipCode"], true);
}

#[test]
fn two_codes_seal_the_list_and_bring_it_back_with_maximum_privacy() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    assert_eq!(contacts_in(&w, &codes), Some(1));
    let st: RecoveryStatusView = w.alice.query(Query::GetRecoveryStatus { ctx: w.a.clone() });
    assert!(st.relationship_code && !st.reconnection_limited);
    // The safety code alone cannot open the list, and lowering the level does not put it in the clear.
    choose_level(
        &mut w,
        "rec",
        PrivacyPolicyLevel::Recommended,
        "recommended",
    );
    assert_eq!(contacts_in(&w, &codes), Some(1));

    let mut f = fresh(&w.net);
    assert_eq!(
        begin(&mut f, &codes.safety, Some(&codes.contacts)),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(f.view().unwrap().contact_list, Some(ContactListCode::Open));
    finish(&mut w, &mut f);
    assert_eq!(restored(&f), 1);
    let app = f.app();
    assert_eq!(app["privacyLevel"], "maximum");
    assert_eq!(app["relationshipCode"], true);
    let st = status(&f);
    assert!(st.relationship_code && !st.locked_contacts && !st.reconnection_limited);
    // Nothing is written after a recovery until a new safety code is made, so the sealed copy stays.
    settle_new_record(&mut f);
    assert_eq!(st.record, Some(RecoveryRecordCode::NeedsNewKey));
    assert_eq!(contacts_in(&w, &codes), Some(1));
}

#[test]
fn without_the_second_code_the_list_waits_sealed_until_it_is_typed() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    let mut f = fresh(&w.net);
    assert_eq!(
        begin(&mut f, &codes.safety, None),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        f.view().unwrap().contact_list,
        Some(ContactListCode::Locked)
    );
    finish(&mut w, &mut f);
    assert_eq!(restored(&f), 0);
    let st = status(&f);
    assert!(st.locked_contacts && st.relationship_code);
    // Nothing is written over the sealed copy, and no key is on the new device.
    settle_new_record(&mut f);
    assert_eq!(st.record, Some(RecoveryRecordCode::NeedsNewKey));
    assert_eq!(contacts_in(&w, &codes), Some(1));
    // It survives a restart, a code of another pair is refused, and the right one opens it.
    f.rt.restart();
    f.ctx = f.rt.open("q");
    let older = older_pair_code(&mut w);
    assert_eq!(add(&mut f, "wrong", &older), INVALID);
    assert_eq!(add(&mut f, "safety", &codes.safety), INVALID);
    assert_eq!(
        add(&mut f, "right", &codes.contacts),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(restored(&f), 1);
    let st = status(&f);
    assert!(!st.locked_contacts);
    assert_eq!(
        add(&mut f, "again", &codes.contacts),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
}

#[test]
fn the_second_code_can_be_typed_while_the_wait_runs() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    let mut f = fresh(&w.net);
    begin(&mut f, &codes.safety, None);
    assert_eq!(
        f.go("req", IntentBody::RequestRecovery),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        add(&mut f, "late", &codes.contacts),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(f.view().unwrap().contact_list, Some(ContactListCode::Open));
    settle_all(&mut [(&mut w.bob, &w.b)]);
    f.tick(&mono(1, 0));
    f.tick(&mono(1, WAIT_MS + 5));
    assert!(f.view().is_none());
    assert_eq!(restored(&f), 1);
}

#[test]
fn a_code_of_another_sheet_or_a_sheet_as_the_wrong_code_is_refused() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    let other = older_pair_code(&mut w);
    let mut f = fresh(&w.net);
    assert_eq!(begin(&mut f, &codes.safety, Some(&other)), INVALID);
    assert_eq!(
        f.go(
            "b2",
            IntentBody::BeginRecovery {
                recovery_key: codes.safety.clone(),
                home: String::new(),
                place: None,
                relationship_code: Some(codes.safety.clone()),
            }
        ),
        INVALID
    );
    // The second code is no way in.
    assert_eq!(
        f.go(
            "b3",
            IntentBody::BeginRecovery {
                recovery_key: codes.contacts.clone(),
                home: String::new(),
                place: None,
                relationship_code: None,
            }
        ),
        INVALID
    );
    assert!(f.view().is_none());
}

#[test]
fn a_rewritten_record_cannot_take_the_list_away_once_it_was_read() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    let mut f = fresh(&w.net);
    begin(&mut f, &codes.safety, Some(&codes.contacts));
    assert_eq!(
        f.go("req", IntentBody::RequestRecovery),
        Some(OutcomeClass::Committed)
    );
    // The holder of the safety code writes a later record with a list nobody can open.
    let k = keys(&codes);
    let mut r = record(&w, &k);
    r.generation += 1;
    r.relationships = Relationships::Sealed(vec![0; 64]);
    let sealed = rr::seal_envelope(&k, &SCOPE, [9; 12], &r.to_padded_bytes().unwrap()).unwrap();
    w.net.recovery_replace(&k.locator, sealed);
    settle_all(&mut [(&mut w.bob, &w.b)]);
    f.tick(&mono(1, 0));
    f.tick(&mono(1, WAIT_MS + 5));
    assert!(f.view().is_none(), "account recovery finished");
    assert_eq!(restored(&f), 1);
}

#[test]
fn a_clear_list_beside_a_two_code_sheet_is_not_believed() {
    let mut w = world();
    let codes = with_two_codes(&mut w);
    let k = keys(&codes);
    let mut r = record(&w, &k);
    r.generation += 1;
    r.relationships = Relationships::Plain(Default::default());
    let sealed = rr::seal_envelope(&k, &SCOPE, [9; 12], &r.to_padded_bytes().unwrap()).unwrap();
    w.net.recovery_replace(&k.locator, sealed);
    let mut f = fresh(&w.net);
    begin(&mut f, &codes.safety, Some(&codes.contacts));
    assert_eq!(
        f.view().unwrap().contact_list,
        Some(ContactListCode::Unreadable)
    );
    finish(&mut w, &mut f);
    assert_eq!(restored(&f), 0);
}

/// Ten account changes after the code was made: the saved code still works alone, because the record carries the
/// states back to its checkpoint (ADR-0443). Before, nine changes asked for a new code.
#[test]
fn a_saved_code_outlives_more_than_nine_account_changes() {
    use common::linked_world::{LAPTOP, Party, World};

    let mut w = World::new("segment");
    w.p[LAPTOP]
        .rt
        .set_recovery_place(Some(common::recovery_world::place()));
    let (op, ok) = (w.op(), w.op());
    w.dispatch(LAPTOP, &op, IntentBody::ReplaceRecoveryKey);
    w.flush(LAPTOP);
    let safety = w.p[LAPTOP]
        .rt
        .query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: w.p[LAPTOP].ctx.clone(),
            key_operation_id: op.clone(),
        })
        .expect("key")
        .sheet
        .expect("sheet");
    w.dispatch(
        LAPTOP,
        &ok,
        IntentBody::ConfirmRecoveryKeyStored {
            key_operation_id: op,
        },
    );
    w.settle();

    for n in 0..5 {
        let mut rt = om_core::runtime::Runtime::new(&format!("segment-extra-{n}"), &w.net);
        let ctx = rt.open("p");
        // Its clock is where the others' are.
        rt.tick(n * 2 * common::recovery_world::H);
        w.p.push(Party { rt, ctx });
        let device = w.p.len() - 1;
        w.link(device);
        let laptop = &mut w.p[LAPTOP];
        let view: DevicesView = laptop.rt.query(Query::GetDevices {
            ctx: laptop.ctx.clone(),
        });
        let id = view
            .devices
            .iter()
            .find(|d| !d.is_current && d.state == DeviceStateCode::Active)
            .expect("the linked device")
            .id
            .clone();
        let confirmation = common::confirmation(&mut laptop.rt, &laptop.ctx, "RevokeDevice", &id);
        let op = w.op();
        w.dispatch(
            LAPTOP,
            &op,
            IntentBody::RevokeDevice {
                device_id: id,
                confirmation,
            },
        );
        w.settle();
        w.later(2 * common::recovery_world::H);
    }

    let laptop = &w.p[LAPTOP];
    let status: RecoveryStatusView = laptop.rt.query(Query::GetRecoveryStatus {
        ctx: laptop.ctx.clone(),
    });
    assert_eq!(status.record, Some(RecoveryRecordCode::Ready));
    let keys = RecordKeys::derive(parsed(&safety).root().expect("root"), &SCOPE);
    let (_, env) = w.net.recovery_record(&keys.locator).expect("record");
    let Plain::Record(record) = rr::open(&keys, &SCOPE, &env).expect("opens") else {
        panic!("a record");
    };
    assert!(record.evidence.tail.len() == 8 && !record.evidence.anchor_segment.is_empty());

    let mut f = fresh(&w.net);
    f.begin(&safety);
    assert_eq!(f.view().unwrap().stage, om_core::state::JoinStage::Found);
    assert_eq!(
        f.view().unwrap().evidence,
        om_core::state::EvidenceStage::Pinned
    );
    assert_eq!(
        f.go("req", IntentBody::RequestRecovery),
        Some(OutcomeClass::Committed)
    );
    f.tick(&mono(1, 0));
    f.tick(&mono(1, WAIT_MS + 5));
    assert!(f.view().is_none(), "account recovery finished");
}
