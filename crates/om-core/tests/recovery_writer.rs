// SPDX-License-Identifier: MPL-2.0
//! The RecoveryRecord writer (ADR-0199 section 6) against the loopback RecoveryStore: first write at the custodian
//! confirmation, the author's slot staged in the same transaction as the ACS change, compare-and-swap, the steward's
//! refresh slots, identical bytes on a retry after a restart, and a kit that is not in a backup.

mod common;

use om_core::api::*;
use om_core::crypto::hex;
use om_core::host::NetCall;
use om_core::recovery_record::{
    self as rr, Plain, RecordKeys, RecoveryPlace, generation_acs, generation_refresh,
    record_generation,
};
use om_core::runtime::{LoopbackNetwork, Runtime};

const SCOPE: [u8; 32] = [7; 32];
const DAY: u64 = 86_400_000;

fn place() -> RecoveryPlace {
    RecoveryPlace {
        host: "home.example".into(),
        port: None,
        scope: SCOPE,
    }
}

fn root_from_groups(groups: &[String]) -> [u8; 32] {
    const A: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut bits = String::new();
    for c in groups.concat().chars() {
        bits.push_str(&format!("{:05b}", A.find(c).unwrap()));
    }
    let v: Vec<u8> = (0..32)
        .map(|i| u8::from_str_radix(&bits[i * 8..i * 8 + 8], 2).unwrap())
        .collect();
    v.try_into().unwrap()
}

struct W {
    rt: Runtime,
    ctx: ProfileExecutionContext,
    keys: RecordKeys,
    root: [u8; 32],
}

fn world(with_place: bool) -> W {
    let net = LoopbackNetwork::default();
    let mut rt = Runtime::new("writer", &net);
    if with_place {
        rt.set_recovery_place(Some(place()));
    }
    let ctx = rt.open("p");
    rt.dispatch(
        &ctx,
        "create",
        IntentBody::CreateIdentityProfile { label: "Me".into() },
    );
    rt.flush_net(&ctx);
    let key: RecoveryKeyView = rt
        .query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: ctx.clone(),
            key_operation_id: "create".into(),
        })
        .expect("recovery key");
    let root = root_from_groups(&key.groups);
    W {
        rt,
        ctx,
        keys: RecordKeys::derive(&root, &SCOPE),
        root,
    }
}

fn confirm(w: &mut W) {
    w.rt.dispatch(
        &w.ctx,
        "saved",
        IntentBody::ConfirmRecoveryKeyStored {
            key_operation_id: "create".into(),
        },
    );
}

fn puts(w: &W) -> Vec<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    w.rt.net.recovery_puts()
}

fn stored(w: &W) -> rr::RecoveryRecord {
    let (_, bytes) =
        w.rt.net
            .recovery_record(&w.keys.locator)
            .expect("a stored record");
    match rr::open(&w.keys, &SCOPE, &bytes).expect("opens") {
        Plain::Record(r) => *r,
        _ => panic!("not a record"),
    }
}

#[test]
fn no_write_before_the_key_is_confirmed_and_one_after() {
    let mut w = world(true);
    w.rt.flush_net(&w.ctx);
    assert!(
        puts(&w).is_empty(),
        "nothing before the person confirmed the key"
    );
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    assert_eq!(puts(&w).len(), 1);
    let r = stored(&w);
    assert_eq!(generation_refresh(r.generation), 0, "the author's slot");
    assert_eq!(generation_acs(r.generation), r.head.generation);
    r.verify().expect("the evidence holds together");
    assert_eq!(r.providers[0].host, "home.example");
    assert_eq!(r.providers[0].scope, Some(SCOPE));
    // the loopback Home holds ciphertext of a bucket size, never the plaintext
    let (_, bytes) = w.rt.net.recovery_record(&w.keys.locator).unwrap();
    assert!(rr::open_envelope(&w.keys, &[8; 32], &bytes).is_err());
    let _ = w.root;
}

#[test]
fn an_account_without_a_place_shows_the_key_alone_and_writes_nothing() {
    let mut w = world(false);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    assert!(puts(&w).is_empty());
    let s = common::app_state(&w.rt, &w.ctx);
    assert!(s["recoveryKit"].is_null());
}

#[test]
fn an_acs_change_stages_the_authors_write_in_the_same_transaction() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let first = stored(&w);
    let (_, step) = w.rt.core.debug_link_messaging_device(&w.ctx).expect("link");
    assert!(step.commit.is_some());
    // before anything is flushed: the new write is already in the same committed state as the new head
    w.rt.settle(&step);
    let owed: Vec<_> = w.rt.core.net_ops(&w.ctx).unwrap();
    let status: RecoveryStatusView = w.rt.query(Query::GetRecoveryStatus { ctx: w.ctx.clone() });
    assert_ne!(status.record, Some(RecoveryRecordCode::Ready));
    let put = owed
        .iter()
        .find_map(|o| match &o.call {
            NetCall::RecoveryPut {
                scope,
                if_match,
                bytes,
                ..
            } => {
                assert_eq!(
                    *scope,
                    hex(&SCOPE),
                    "the Home must advertise the kit's scope"
                );
                Some((if_match.clone(), bytes.clone()))
            }
            _ => None,
        })
        .expect("a staged put");
    assert!(
        put.0.is_some(),
        "compare-and-swap against the acknowledged ETag"
    );
    w.rt.flush_net(&w.ctx);
    let second = stored(&w);
    assert!(generation_acs(second.generation) > generation_acs(first.generation));
    assert_eq!(generation_refresh(second.generation), 0);
    assert_eq!(
        second.evidence.tail.len(),
        1,
        "the previous state rides as tail"
    );
    second.verify().expect("verifies");
    assert_eq!(puts(&w).len(), 2);
}

#[test]
fn the_steward_refreshes_a_quiet_record_in_slot_one() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let first = stored(&w);
    w.rt.core_tick_days(91);
    w.rt.pump(&w.ctx);
    let second = stored(&w);
    assert_eq!(
        generation_acs(second.generation),
        generation_acs(first.generation)
    );
    assert_eq!(generation_refresh(second.generation), 1);
}

trait Days {
    fn core_tick_days(&self, d: u64);
}
impl Days for Runtime {
    fn core_tick_days(&self, d: u64) {
        self.tick(d * DAY);
    }
}

fn foreign(w: &W, refresh: u32) -> Vec<u8> {
    let mut r = stored(w);
    r.generation = record_generation(generation_acs(r.generation), refresh).unwrap();
    let padded = r.to_padded_bytes().unwrap();
    rr::seal_envelope(&w.keys, &SCOPE, [9; 12], &padded).unwrap()
}

#[test]
fn a_newer_record_from_another_writer_is_not_overwritten() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    w.rt.core_tick_days(91);
    // Core stages refresh 1; another writer's refresh 7 of the same head lands first
    let tick = w.rt.core.notice_tick(&w.ctx).unwrap();
    w.rt.settle(&tick);
    let theirs = foreign(&w, 7);
    w.rt.net.recovery_replace(&w.keys.locator, theirs.clone());
    for _ in 0..3 {
        w.rt.flush_net(&w.ctx);
    }
    let (_, now) = w.rt.net.recovery_record(&w.keys.locator).unwrap();
    assert_eq!(now, theirs, "ours was dropped, theirs stands");
    let s = common::app_state(&w.rt, &w.ctx);
    assert!(s["recoveryWriter"]["staged"].is_null());
    assert_eq!(
        s["recoveryWriter"]["ackedGeneration"].as_u64().unwrap() & 0xF_FFFF,
        7
    );
}

#[test]
fn a_lower_record_is_replaced_against_the_current_etag() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let (_, step) = w.rt.core.debug_link_messaging_device(&w.ctx).unwrap();
    w.rt.settle(&step);
    // another writer moved the record on (a refresh slot of the OLD head) before our put lands
    let theirs = foreign(&w, 5); // the sealed copy of the stored (old-head) record at refresh 5
    w.rt.net.recovery_replace(&w.keys.locator, theirs);
    for _ in 0..3 {
        w.rt.flush_net(&w.ctx);
    }
    let r = stored(&w);
    assert_eq!(generation_refresh(r.generation), 0);
    assert_eq!(
        r.evidence.tail.len(),
        1,
        "ours (the newer head) is what stands"
    );
}

#[test]
fn conflicting_content_in_the_same_slot_leaves_the_write_unacknowledged() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    w.rt.core_tick_days(91);
    let tick = w.rt.core.notice_tick(&w.ctx).unwrap();
    w.rt.settle(&tick);
    let mut other = stored(&w);
    other.generation = record_generation(other.head.generation, 1).unwrap();
    other.providers[0].host = "other.example".into();
    let bytes =
        rr::seal_envelope(&w.keys, &SCOPE, [9; 12], &other.to_padded_bytes().unwrap()).unwrap();
    w.rt.net.recovery_replace(&w.keys.locator, bytes);
    for _ in 0..3 {
        w.rt.flush_net(&w.ctx);
    }
    let ctx = w.rt.restart().remove(0);
    let app = common::app_state(&w.rt, &ctx);
    assert!(!app["recoveryWriter"]["staged"].is_null());
    assert_ne!(
        app["recoveryWriter"]["ackedGeneration"].as_u64(),
        Some(other.generation)
    );
}

#[test]
fn a_retry_after_a_restart_sends_the_same_bytes_and_request_id_and_stores_once() {
    let mut w = world(true);
    confirm(&mut w);
    let before: Vec<_> = w.rt.core.net_ops(&w.ctx).unwrap();
    let call1 = before
        .iter()
        .find(|o| matches!(o.call, NetCall::RecoveryPut { .. }))
        .expect("staged")
        .call
        .clone();
    // maybe-sent: the Home stored it but the answer was lost, then the process restarted
    w.rt.net.perform(&call1);
    let ctxs = w.rt.restart();
    let ctx = ctxs[0].clone();
    let after = w.rt.core.net_ops(&ctx).unwrap();
    let call2 = after
        .iter()
        .find(|o| matches!(o.call, NetCall::RecoveryPut { .. }))
        .expect("still owed")
        .call
        .clone();
    assert_eq!(call1, call2, "identical bytes, request id and precondition");
    w.rt.flush_net(&ctx);
    assert_eq!(w.rt.net.recovery_puts().len(), 1, "stored once");
}

fn turn(w: &mut W) {
    let step = w.rt.core.notice_tick(&w.ctx).unwrap();
    w.rt.settle(&step);
}

fn record_code(w: &W) -> Option<RecoveryRecordCode> {
    w.rt.query::<RecoveryStatusView>(Query::GetRecoveryStatus { ctx: w.ctx.clone() })
        .record
}

fn owed_put(w: &W) -> Option<NetCall> {
    w.rt.core
        .net_ops(&w.ctx)
        .unwrap()
        .into_iter()
        .map(|o| o.call)
        .find(|c| matches!(c, NetCall::RecoveryPut { .. }))
}

/// A first write the Home refused for good: out of the outbox, still staged.
fn refused() -> (W, NetCall) {
    let mut w = world(true);
    confirm(&mut w);
    let put = owed_put(&w).expect("staged");
    w.rt.net.recovery_refuse(Some(RejectReason::PolicyDenied));
    w.rt.flush_net(&w.ctx);
    turn(&mut w);
    assert_eq!(
        owed_put(&w),
        None,
        "a refused write is not sent again at once"
    );
    (w, put)
}

#[test]
fn a_write_refused_for_good_goes_again_after_a_day_with_the_same_bytes() {
    let (mut w, put) = refused();
    w.rt.tick(DAY - 1);
    turn(&mut w);
    assert_eq!(owed_put(&w), None);
    w.rt.tick(1);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::NeedsAttention));
    turn(&mut w);
    assert_eq!(owed_put(&w), Some(put), "identical bytes and request id");
    // Refused again: still only once a day.
    w.rt.flush_net(&w.ctx);
    turn(&mut w);
    assert_eq!(owed_put(&w), None);
    w.rt.tick(DAY);
    turn(&mut w);
    w.rt.net.recovery_refuse(None);
    w.rt.flush_net(&w.ctx);
    assert_eq!(puts(&w).len(), 1);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
}

#[test]
fn the_person_can_try_a_refused_write_again() {
    let (mut w, put) = refused();
    w.rt.net.recovery_refuse(None);
    w.rt.dispatch(&w.ctx, "retry", IntentBody::RetryRecoveryRecord);
    assert_eq!(w.rt.outcome(&w.ctx, "retry"), Some(OutcomeClass::Committed));
    assert_eq!(owed_put(&w), Some(put));
    w.rt.flush_net(&w.ctx);
    assert_eq!(puts(&w).len(), 1);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
    // Nothing is owed: asking again sends nothing.
    w.rt.dispatch(&w.ctx, "again", IntentBody::RetryRecoveryRecord);
    assert_eq!(owed_put(&w), None);
}

#[test]
fn trying_again_without_a_kept_record_is_refused() {
    let mut w = world(false);
    confirm(&mut w);
    w.rt.dispatch(&w.ctx, "retry", IntentBody::RetryRecoveryRecord);
    assert_eq!(
        w.rt.outcome(&w.ctx, "retry"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
}

#[test]
fn past_the_contact_limit_the_least_recently_active_are_left_out() {
    use om_core::state::ProfileState;
    let mut w = common::recovery_world::world();
    let conversations: Vec<ConversationSummary> = w
        .alice
        .query(Query::GetConversationList { ctx: w.a.clone() });
    w.alice.dispatch(
        &w.a,
        "hi",
        IntentBody::SendMessage {
            conversation_id: conversations[0].id.clone(),
            draft: Draft {
                text: "hi".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    w.alice.flush_net(&w.a);
    let mut st = ProfileState::decode("many".into(), &w.alice.store.records("p-a")).unwrap();
    let (_, contact) = st.app.relationships.pop_first().expect("one contact");
    // 300 contacts, added one after the other; the first one added has the newest message.
    let added = contact.created_at;
    for n in 0..300u64 {
        let mut c = contact.clone();
        c.id = format!("{n:064x}");
        c.canon_id = Some(format!("{n:064x}"));
        c.created_at = added + n;
        c.messages.clear();
        st.app.relationships.insert(c.id.clone(), c);
    }
    let mut newest = contact.messages.last().cloned().expect("a message");
    newest.sent_at = added + 1000;
    st.app
        .relationships
        .get_mut(&format!("{:064x}", 0))
        .unwrap()
        .messages
        .push(newest);
    for (key, value) in st.encode().unwrap() {
        w.alice.store.replace_record("p-a", &key, value);
    }
    let ctx = w.alice.restart().remove(0);
    w.alice.tick(91 * DAY);
    let step = w.alice.core.notice_tick(&ctx).unwrap();
    w.alice.settle(&step);
    w.alice.flush_net(&ctx);
    let (_, bytes) = w.net.recovery_record(&w.keys.locator).unwrap();
    let Plain::Record(r) = rr::open(&w.keys, &SCOPE, &bytes).unwrap() else {
        panic!("a record");
    };
    let rr::Relationships::Plain(snapshot) = &r.relationships else {
        panic!("a plain snapshot");
    };
    let kept: Vec<u64> = snapshot
        .entries
        .iter()
        .map(|e| u64::from_be_bytes(e.conversation_id[24..].try_into().unwrap()))
        .collect();
    assert!(snapshot.truncated);
    // The first contact stays for its message; the next 44 are the least active. The order is not the activity order.
    let expected: Vec<u64> = std::iter::once(0).chain(45..300).collect();
    assert_eq!(kept, expected);
}

#[test]
fn a_record_too_large_for_the_home_says_so_and_is_not_sent_again_until_the_account_changes() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.net.recovery_refuse(Some(RejectReason::TooLarge));
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::TooLarge));
    w.rt.net.recovery_refuse(None);
    w.rt.tick(2 * DAY);
    turn(&mut w);
    assert_eq!(owed_put(&w), None);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::TooLarge));
    let (_, step) = w.rt.core.debug_link_messaging_device(&w.ctx).unwrap();
    w.rt.settle(&step);
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
}

/// A device whose last acknowledged write names a state that is not in its own chain, and that owes no write.
fn stranded(mut w: W) -> W {
    use om_core::state::ProfileState;
    let mut st = ProfileState::decode("stranded".into(), &w.rt.store.records("p")).unwrap();
    st.app.recovery_writer.acked_head_hash = Some("ab".repeat(32));
    st.app.recovery_writer.staged = None;
    st.app
        .outbox
        .retain(|e| !matches!(e.call, NetCall::RecoveryPut { .. }));
    for (key, value) in st.encode().unwrap() {
        w.rt.store.replace_record("p", &key, value);
    }
    w.ctx = w.rt.restart().remove(0);
    turn(&mut w);
    w
}

fn reads(w: &W) -> usize {
    w.rt.core
        .net_ops(&w.ctx)
        .unwrap()
        .iter()
        .filter(|o| matches!(o.call, NetCall::RecoveryGet { .. }))
        .count()
}

/// The device that wrote the first record and then changed the account, before that change's write reached the Home.
fn behind_by_one() -> W {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let (_, step) = w.rt.core.debug_link_messaging_device(&w.ctx).unwrap();
    w.rt.settle(&step);
    w
}

#[test]
fn an_acknowledged_state_outside_the_own_chain_is_settled_by_reading_the_record() {
    // The record is the device's own, for its current state.
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let mut w = stranded(w);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::NeedsAttention));
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
    assert_eq!(puts(&w).len(), 1, "nothing had to be written");
}

#[test]
fn an_older_record_of_the_own_chain_is_replaced_after_the_read() {
    let mut w = stranded(behind_by_one());
    for _ in 0..3 {
        w.rt.flush_net(&w.ctx);
        w.rt.tick(DAY / 12);
        turn(&mut w);
    }
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
    assert_eq!(stored(&w).evidence.tail.len(), 1, "the newer state stands");
}

#[test]
fn a_lost_record_is_written_again_after_the_read() {
    let w = behind_by_one();
    w.rt.net.recovery_drop(&w.keys.locator);
    let mut w = stranded(w);
    for _ in 0..3 {
        w.rt.flush_net(&w.ctx);
        w.rt.tick(DAY / 12);
        turn(&mut w);
    }
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
    stored(&w).verify().expect("verifies");
}

/// A record this device cannot verify is never overwritten and never taken as its own. It is read once a day, or when
/// the person asks.
#[test]
fn a_record_that_does_not_verify_stays_a_conflict_and_is_read_again_when_asked() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let (_, good) = w.rt.net.recovery_record(&w.keys.locator).unwrap();
    w.rt.net.recovery_replace(&w.keys.locator, vec![0; 64]);
    let mut w = stranded(w);
    assert_eq!(reads(&w), 1);
    w.rt.flush_net(&w.ctx);
    turn(&mut w);
    assert_eq!(reads(&w), 0, "not on every turn");
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::NeedsAttention));
    assert_eq!(puts(&w).len(), 1, "nothing is written over it");
    w.rt.tick(DAY);
    turn(&mut w);
    assert_eq!(reads(&w), 1, "once a day");
    w.rt.flush_net(&w.ctx);
    w.rt.net.recovery_replace(&w.keys.locator, good);
    w.rt.dispatch(&w.ctx, "retry", IntentBody::RetryRecoveryRecord);
    assert_eq!(reads(&w), 1, "trying again reads the record");
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
}

/// A refresh renews a record that is already saved. A Home that finds the new one too large still holds the old one, so
/// the status stays and OM keeps trying: a Home drops a record that nobody writes for a long time.
#[test]
fn a_refresh_too_large_for_the_home_keeps_the_saved_record_and_is_tried_again() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let first = stored(&w).generation;
    w.rt.net.recovery_refuse(Some(RejectReason::TooLarge));
    w.rt.tick(91 * DAY);
    turn(&mut w);
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
    // Still no room three months later: said while the saved record has most of a year left.
    w.rt.tick(91 * DAY);
    turn(&mut w);
    w.rt.flush_net(&w.ctx);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::TooLarge));
    assert_eq!(
        stored(&w).generation,
        first,
        "the saved record is untouched"
    );
    w.rt.net.recovery_refuse(None);
    turn(&mut w);
    w.rt.flush_net(&w.ctx);
    assert_eq!(stored(&w).generation, first, "not sent on every turn");
    w.rt.tick(91 * DAY);
    turn(&mut w);
    w.rt.flush_net(&w.ctx);
    assert!(stored(&w).generation > first);
    assert_eq!(record_code(&w), Some(RecoveryRecordCode::Ready));
}

#[test]
fn maximum_privacy_says_that_reconnecting_is_limited_while_a_record_is_kept() {
    for (with_place, expected) in [(true, true), (false, false)] {
        let mut w = world(with_place);
        confirm(&mut w);
        let limited = |w: &W| {
            w.rt.query::<RecoveryStatusView>(Query::GetRecoveryStatus { ctx: w.ctx.clone() })
                .reconnection_limited
        };
        assert!(!limited(&w));
        let confirmation =
            common::confirmation(&mut w.rt, &w.ctx, "ChangePrivacyPolicy", "maximum");
        w.rt.dispatch(
            &w.ctx,
            "maximum",
            IntentBody::ChangePrivacyPolicy {
                policy: PrivacyPolicyLevel::Maximum,
                confirmation,
            },
        );
        assert_eq!(
            w.rt.outcome(&w.ctx, "maximum"),
            Some(OutcomeClass::Committed)
        );
        assert_eq!(limited(&w), expected);
    }
}

#[test]
fn the_kit_is_not_in_a_backup() {
    let mut w = world(true);
    confirm(&mut w);
    w.rt.flush_net(&w.ctx);
    let app: om_core::state::AppState =
        serde_json::from_value(common::app_state(&w.rt, &w.ctx)).expect("app state");
    assert!(app.recovery_kit.is_some());
    let archive = om_core::backup::collect(&app, 0).expect("collect");
    let body = om_core::backup::encode_body(&archive);
    for secret in [
        &w.keys.write_cap,
        &w.keys.read_cap,
        &w.keys.record_key,
        &w.root,
    ] {
        assert!(!body.windows(32).any(|x| x == secret.as_slice()));
    }
}
