// SPDX-License-Identifier: MPL-2.0
//! Channel reader and writer (ADR-0365).

use super::*;
use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
use crate::crypto::{hex, unhex};

fn rng(label: &[u8]) -> InsecureTestRng {
    InsecureTestRng::from_label(label)
}

fn reader(o: &Owner) -> Reader {
    Reader::open(o.publication_id(), &o.pin().unwrap(), o.control_log()).unwrap()
}

#[test]
fn link_pin_matches_the_vector() {
    let v: serde_json::Value = serde_json::from_str(include_str!(
        "../../../verification/vectors/publication-link-pin-v1.json"
    ))
    .unwrap();
    let field =
        |k: &str| -> [u8; 32] { unhex(v[k].as_str().unwrap()).unwrap().try_into().unwrap() };
    let pin = link_pin(
        &field("publication_id"),
        &field("genesis_acs_hash"),
        &field("genesis_control_hash"),
    );
    assert_eq!(hex(&pin), v["pin"].as_str().unwrap());
}

#[test]
fn a_follower_reads_a_post_an_edit_and_a_retraction() {
    let mut r = rng(b"channel-read");
    let mut o = Owner::create("News", "", &mut r).unwrap();
    let mut seen = reader(&o);
    seen.open_segment(o.public_key()).unwrap();
    let (id, post) = o.post("first", 1_000, &mut r).unwrap();
    o.uploaded();
    seen.accept_event(&post).unwrap();
    assert_eq!(seen.posts()[0].text, "first");
    let edit = o.edit(id, "second", 2_000, &mut r).unwrap();
    o.uploaded();
    seen.accept_event(&edit).unwrap();
    assert!(seen.posts()[0].edited);
    assert_eq!(seen.posts()[0].text, "second");
    let gone = o.retract(id, 3_000, &mut r).unwrap();
    o.uploaded();
    seen.accept_event(&gone).unwrap();
    assert!(seen.posts()[0].retracted);
    assert_eq!(seen.posts()[0].text, "");
    assert_eq!(seen.accept_event(&gone), Ok(EventOutcome::Duplicate));
    assert_eq!(o.edit(id, "no", 4_000, &mut r), Err(Error::UnknownPost));
}

#[test]
fn a_swapped_genesis_or_forged_entry_is_refused() {
    let mut r = rng(b"channel-swap");
    let mine = Owner::create("Mine", "", &mut r).unwrap();
    let other = Owner::create("Other", "", &mut r).unwrap();
    let pin = mine.pin().unwrap();
    assert!(matches!(
        Reader::open(mine.publication_id(), &pin, other.control_log()),
        Err(Error::PinMismatch)
    ));
    // The pinned genesis objects with a state signed by someone else appended.
    let mut log = mine.control_log().to_vec();
    log.push(other.control_log()[2].clone());
    assert!(matches!(
        Reader::open(mine.publication_id(), &pin, &log),
        Err(Error::BadSignature)
    ));
    // Another channel's event under another channel's key.
    let mut seen = reader(&mine);
    assert_eq!(seen.open_segment(other.public_key()), Err(Error::Refused));
}

#[test]
fn the_key_rotates_at_500_events_and_ends_at_64_keys() {
    let mut r = rng(b"channel-rotate");
    let mut o = Owner::create("Busy", "d", &mut r).unwrap();
    let first_pin = o.pin().unwrap();
    let first_key = o.public_key().to_vec();
    let mut events = Vec::new();
    for i in 0..SEGMENT_EVENTS {
        events.push(o.post("x", i, &mut r).unwrap().1);
        o.uploaded();
    }
    assert_eq!(o.post("x", 0, &mut r), Err(Error::RotationNeeded));
    o.rotate(&mut r).unwrap();
    let next = o.post("after", 600, &mut r).unwrap().1;
    o.uploaded();
    assert_eq!(o.pin().unwrap(), first_pin);
    let mut seen = reader(&o);
    assert_eq!(seen.segments().len(), 2);
    seen.open_segment(&first_key).unwrap();
    for e in &events {
        assert_eq!(seen.accept_event(e), Ok(EventOutcome::Accepted));
    }
    seen.open_segment(o.public_key()).unwrap();
    assert_eq!(seen.accept_event(&next), Ok(EventOutcome::Accepted));
    for _ in 2..MAX_KEYS {
        o.rotate(&mut r).unwrap();
    }
    assert_eq!(o.rotate(&mut r), Err(Error::Full));
    o.next_seq = SEGMENT_EVENTS;
    assert_eq!(o.post("x", 0, &mut r), Err(Error::Full));
}

#[test]
fn a_crash_before_upload_reuses_the_signed_bytes_and_the_tip_must_be_read() {
    let mut r = rng(b"channel-crash");
    let mut o = Owner::create("News", "", &mut r).unwrap();
    let (_, signed) = o.post("one", 1, &mut r).unwrap();
    let mut o = Owner::from_bytes(&o.to_bytes()).unwrap();
    assert_eq!(o.pending(), Some(signed.as_slice()));
    assert_eq!(o.post("two", 2, &mut r), Err(Error::TipUnknown));
    // The log never got it: it stays pending and nothing else is signed over its number.
    let mut empty = reader(&o);
    let log = o.control_log().to_vec();
    assert_eq!(o.sync(&log, &empty), Err(Error::TipUnknown));
    empty.open_segment(o.public_key()).unwrap();
    o.sync(&log, &empty).unwrap();
    assert_eq!(o.pending(), Some(signed.as_slice()));
    assert_eq!(o.post("two", 2, &mut r), Err(Error::Pending));
    o.uploaded();
    o.post("two", 2, &mut r).unwrap();
}

#[test]
fn an_old_backup_adopts_what_the_beacon_holds() {
    let mut r = rng(b"channel-restore");
    let mut o = Owner::create("News", "", &mut r).unwrap();
    let backup = o.to_bytes();
    let (_, one) = o.post("one", 1, &mut r).unwrap();
    o.uploaded();
    let mut restored = Owner::from_bytes(&backup).unwrap();
    let mut seen = reader(&o);
    seen.open_segment(o.public_key()).unwrap();
    seen.accept_event(&one).unwrap();
    let log = o.control_log().to_vec();
    restored.sync(&log, &seen).unwrap();
    assert!(!restored.key_lost());
    let (_, two) = restored.post("two", 2, &mut r).unwrap();
    assert_eq!(seen.accept_event(&two), Ok(EventOutcome::Accepted));

    // A key made after the backup: its secret is gone, so it is retired and a new one appointed.
    o.rotate(&mut r).unwrap();
    let mut restored = Owner::from_bytes(&backup).unwrap();
    let log = o.control_log().to_vec();
    let mut seen = reader(&o);
    seen.open_segment(restored.public_key()).unwrap();
    seen.accept_event(&one).unwrap();
    restored.sync(&log, &seen).unwrap();
    assert!(restored.key_lost());
    assert_eq!(restored.post("x", 3, &mut r), Err(Error::RotationNeeded));
    restored.rotate(&mut r).unwrap();
    assert!(!restored.key_lost());
    let (_, three) = restored.post("three", 3, &mut r).unwrap();
    let mut seen = reader(&restored);
    seen.open_segment(restored.public_key()).unwrap();
    assert_eq!(seen.accept_event(&three), Ok(EventOutcome::Accepted));
}

#[test]
fn pub_14_the_discussion_group_is_named_changed_removed_and_kept_on_rotation() {
    let mut r = rng(b"channel-discussion");
    let mut o = Owner::create("News", "d", &mut r).unwrap();
    let pin = o.pin().unwrap();
    let group = [7u8; 32];
    assert_eq!(o.discussion(), None);
    let (_, post) = o.post("first", 1, &mut r).unwrap();
    assert_eq!(o.set_discussion(Some(&group), &mut r), Err(Error::Pending));
    o.uploaded();
    let before = o.control_log().len();
    o.set_discussion(Some(&group), &mut r).unwrap();
    assert_eq!(o.control_log().len(), before + 1);
    // Saying the same again signs nothing.
    o.set_discussion(Some(&group), &mut r).unwrap();
    assert_eq!(o.control_log().len(), before + 1);
    let mut seen = reader(&o);
    assert_eq!(seen.discussion(), Some(group.as_slice()));
    assert_eq!(o.pin().unwrap(), pin);
    // The signing key and its numbering are untouched.
    seen.open_segment(o.public_key()).unwrap();
    assert_eq!(seen.accept_event(&post), Ok(EventOutcome::Accepted));
    let (_, second) = o.post("second", 2, &mut r).unwrap();
    o.uploaded();
    assert_eq!(seen.accept_event(&second), Ok(EventOutcome::Accepted));
    o.rotate(&mut r).unwrap();
    assert_eq!(o.discussion().as_deref(), Some(group.as_slice()));
    assert_eq!(reader(&o).discussion(), Some(group.as_slice()));
    // A follower who already has the channel takes the change as it arrives.
    o.set_discussion(None, &mut r).unwrap();
    seen.accept_control(&o.control_log()[before + 1]).unwrap();
    seen.accept_control(o.control_log().last().unwrap())
        .unwrap();
    assert_eq!(seen.discussion(), None);
    assert_eq!(reader(&o).discussion(), None);
}

#[test]
fn naming_a_group_never_takes_the_room_left_for_new_keys() {
    let mut r = rng(b"channel-discussion-limit");
    let mut o = Owner::create("News", "", &mut r).unwrap();
    let mut changes = 0;
    loop {
        let group = [(changes % 2) as u8 + 1; 32];
        match o.set_discussion(Some(&group), &mut r) {
            Ok(()) => changes += 1,
            Err(e) => {
                assert_eq!(e, Error::Limit);
                break;
            }
        }
    }
    assert_eq!(changes, MAX_CONTROL_STATES - MAX_KEYS);
    for _ in 1..MAX_KEYS {
        o.rotate(&mut r).unwrap();
    }
    assert_eq!(o.rotate(&mut r), Err(Error::Full));
    reader(&o);
}
