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

const OWN: &str = "https://poster.example";

/// The owner and one poster listed at [`OWN`].
fn with_poster(r: &mut InsecureTestRng) -> (Owner, Poster) {
    let mut o = Owner::create("Team", "", r).unwrap();
    let mut seen = reader(&o);
    let mut p = Poster::join(&seen, "https://owner.example", OWN, r).unwrap();
    assert_eq!(p.status(&seen), PosterStatus::Waiting);
    assert_eq!(p.post("early", &seen, 1, r), Err(Error::Refused));
    let key_ref: [u8; 32] = p.key_ref().try_into().unwrap();
    o.add_writer(&key_ref, OWN, "Ana", None, &seen, r).unwrap();
    seen = reader(&o);
    assert_eq!(p.status(&seen), PosterStatus::Listed);
    (o, p)
}

/// A reader of the owner's Beacon and the posters' logs, read in the order the app reads them.
fn read(o: &Owner, owner_log: &[Vec<u8>], posters: &[(&Poster, &[Vec<u8>])]) -> Reader {
    let mut seen = reader(o);
    seen.accept_segment(o.public_key(), owner_log).unwrap();
    for (p, log) in posters {
        seen.accept_segment(p.public_key(), log).unwrap();
    }
    seen
}

fn texts(seen: &Reader) -> Vec<String> {
    seen.posts().into_iter().map(|p| p.text).collect()
}

#[test]
fn adr_0444_a_listed_poster_posts_from_their_own_log_and_the_channel_keeps_working() {
    let mut r = rng(b"channel-poster");
    let (mut o, mut p) = with_poster(&mut r);
    let (_, mine) = o.post("from the owner", 1_000, &mut r).unwrap();
    o.uploaded();
    let seen = read(&o, std::slice::from_ref(&mine), &[]);
    // The owner's key stays last, so an older build still treats it as the one in use.
    assert_eq!(
        seen.segments().last(),
        Some(&sha256(&[o.public_key()]).to_vec())
    );
    let (id, theirs) = p.post("from Ana", &seen, 2_000, &mut r).unwrap();
    p.uploaded();
    let seen = read(
        &o,
        std::slice::from_ref(&mine),
        &[(&p, std::slice::from_ref(&theirs))],
    );
    assert_eq!(texts(&seen), ["from the owner", "from Ana"]);
    assert_eq!(seen.posts()[0].writer, None);
    assert_eq!(seen.posts()[1].writer, Some(p.key_ref()));
    let edit = p
        .edit(id, "from Ana, edited", &seen, 3_000, &mut r)
        .unwrap();
    p.uploaded();
    let seen = read(
        &o,
        std::slice::from_ref(&mine),
        &[(&p, &[theirs.clone(), edit.clone()])],
    );
    assert!(seen.posts()[1].edited);
    // A missing poster log hides their posts only.
    assert_eq!(
        texts(&read(&o, std::slice::from_ref(&mine), &[])),
        ["from the owner"]
    );
    // Rotation and the discussion link leave the poster listed.
    o.rotate(&mut r).unwrap();
    o.set_discussion(Some(&[3; 32]), &mut r).unwrap();
    assert!(!o.key_lost());
    assert_eq!(o.posters().len(), 1);
    assert_eq!(o.posters()[0].1, "Ana");
    let restored = Owner::from_bytes(&o.to_bytes()).unwrap();
    assert_eq!(restored.posters(), o.posters());
}

#[test]
fn adr_0444_a_poster_cannot_touch_others_posts_and_the_owner_can_take_theirs_back() {
    let mut r = rng(b"channel-poster-limits");
    let (mut o, p) = with_poster(&mut r);
    let (id, mine) = o.post("from the owner", 1_000, &mut r).unwrap();
    o.uploaded();
    let seen = read(&o, std::slice::from_ref(&mine), &[]);
    // A poster's device that signs a retraction, an edit and a post under the owner's post id changes nothing.
    let forge = |kind, seq, prev, text: Option<&str>, r: &mut InsecureTestRng| {
        let at = EventAt {
            publication_id: &p.publication_id(),
            key: p.key_for_test(),
            control_hash: seen.feed.head().unwrap().hash,
            seq,
            prev,
        };
        signed_event(&at, (kind, id, text, &[]), 2_000, r).unwrap()
    };
    let (a, h) = forge(Kind::Tombstone, 0, None, None, &mut r);
    let (b, h) = forge(Kind::Edit, 1, Some(h), Some("taken over"), &mut r);
    let (c, _) = forge(Kind::Post, 2, Some(h), Some("borrowed id"), &mut r);
    let seen = read(&o, std::slice::from_ref(&mine), &[(&p, &[a, b, c])]);
    assert_eq!(texts(&seen), ["from the owner"]);
    assert!(!seen.posts()[0].retracted);

    let (mut o, mut p) = with_poster(&mut r);
    let seen = read(&o, &[], &[]);
    let (id, theirs) = p.post("spam", &seen, 1, &mut r).unwrap();
    p.uploaded();
    let seen = read(&o, &[], &[(&p, std::slice::from_ref(&theirs))]);
    assert_eq!(o.edit(id, "no", 2, &mut r), Err(Error::UnknownPost));
    let gone = o.retract_any(id, &seen, 2, &mut r).unwrap();
    o.uploaded();
    let seen = read(
        &o,
        std::slice::from_ref(&gone),
        &[(&p, std::slice::from_ref(&theirs))],
    );
    assert!(seen.posts()[0].retracted);
    assert_eq!(seen.posts().len(), 1);
    // Without the poster's log there is nothing to mark.
    assert!(
        read(&o, std::slice::from_ref(&gone), &[])
            .posts()
            .is_empty()
    );

    // Another key's event, or rubbish, in a poster's log stops that log alone.
    let other = Owner::create("Other", "", &mut r)
        .unwrap()
        .post("x", 0, &mut r)
        .unwrap()
        .1;
    for bad in [other, vec![1, 2, 3]] {
        let seen = read(&o, &[], &[(&p, &[theirs.clone(), bad, theirs.clone()])]);
        assert_eq!(texts(&seen), ["spam"]);
    }
}

#[test]
fn adr_0444_removing_a_poster_keeps_what_was_read_and_nothing_written_after() {
    let mut r = rng(b"channel-poster-remove");
    let (mut o, mut p) = with_poster(&mut r);
    let seen = read(&o, &[], &[]);
    let (_, one) = p.post("kept", &seen, 1, &mut r).unwrap();
    p.uploaded();
    let seen = read(&o, &[], &[(&p, std::slice::from_ref(&one))]);
    let (_, later) = p.post("after", &seen, 2, &mut r).unwrap();
    p.uploaded();
    o.remove_writer(&p.key_ref(), &seen, &mut r).unwrap();
    assert!(o.posters().is_empty());
    let seen = read(&o, &[], &[(&p, &[one.clone(), later.clone()])]);
    assert_eq!(texts(&seen), ["kept"]);
    assert_eq!(p.status(&seen), PosterStatus::Removed);
    assert_eq!(p.post("more", &seen, 3, &mut r), Err(Error::Refused));
    // A log rewritten after removal no longer reaches the recorded post: nothing from it is shown.
    let mut rewritten = Poster::from_bytes(&p.to_bytes()).unwrap();
    rewritten.next_seq = 0;
    rewritten.last_hash = None;
    let forged = {
        let at = EventAt {
            publication_id: &rewritten.publication_id(),
            key: rewritten.key_for_test(),
            control_hash: seen.feed.head().unwrap().hash,
            seq: 0,
            prev: None,
        };
        signed_event(
            &at,
            (Kind::Post, [9; 16], Some("rewritten"), &[]),
            1,
            &mut r,
        )
        .unwrap()
        .0
    };
    assert!(read(&o, &[], &[(&p, &[forged])]).posts().is_empty());

    // Removed before anything was read: nothing from the key is shown, whatever its log holds.
    let (mut o, mut p) = with_poster(&mut r);
    let seen = read(&o, &[], &[]);
    let (_, one) = p.post("unseen", &seen, 1, &mut r).unwrap();
    o.remove_writer(&p.key_ref(), &reader(&o), &mut r).unwrap();
    assert!(read(&o, &[], &[(&p, &[one])]).posts().is_empty());
}

#[test]
fn adr_0444_a_restored_poster_reads_its_log_first_and_a_new_key_keeps_the_old_posts() {
    let mut r = rng(b"channel-poster-restore");
    let (mut o, mut p) = with_poster(&mut r);
    let backup = p.to_bytes();
    let seen = read(&o, &[], &[]);
    let (id, one) = p.post("one", &seen, 1, &mut r).unwrap();
    p.uploaded();
    let mut restored = Poster::from_bytes(&backup).unwrap();
    assert_eq!(restored.post("x", &seen, 2, &mut r), Err(Error::TipUnknown));
    assert_eq!(restored.sync(&reader(&o)), Err(Error::TipUnknown));
    let seen = read(&o, &[], &[(&p, std::slice::from_ref(&one))]);
    restored.sync(&seen).unwrap();
    let (_, two) = restored.post("two", &seen, 2, &mut r).unwrap();
    restored.uploaded();
    let both = [one.clone(), two.clone()];
    assert_eq!(texts(&read(&o, &[], &[(&restored, &both)])), ["one", "two"]);

    // The owner adds the poster's new key: the old one is retired at its last post read and both logs show.
    let old = Poster::from_bytes(&restored.to_bytes()).unwrap();
    restored.renew(&mut r);
    let seen = read(&o, &[], &[(&old, &both)]);
    assert_eq!(restored.status(&seen), PosterStatus::Waiting);
    let key_ref: [u8; 32] = restored.key_ref().try_into().unwrap();
    o.add_writer(&key_ref, OWN, "Ana", None, &seen, &mut r)
        .unwrap();
    // The older key still has numbers, so it may be another device of theirs and stays.
    assert_eq!(o.posters().len(), 2);
    let seen = read(&o, &[], &[(&old, &both)]);
    let edit = restored.edit(id, "one, edited", &seen, 3, &mut r).unwrap();
    restored.uploaded();
    let seen = read(
        &o,
        &[],
        &[(&old, &both), (&restored, std::slice::from_ref(&edit))],
    );
    assert_eq!(texts(&seen), ["one, edited", "two"]);
}

#[test]
fn adr_0444_sixteen_posters_and_room_left_for_the_channels_own_keys() {
    let mut r = rng(b"channel-poster-count");
    let mut o = Owner::create("Many", "", &mut r).unwrap();
    let seen = reader(&o);
    for i in 0..MAX_WRITERS {
        let location = format!("https://p{i}.example");
        o.add_writer(&[i as u8; 32], &location, "", None, &seen, &mut r)
            .unwrap();
    }
    assert_eq!(
        o.add_writer(&[99; 32], "https://p99.example", "", None, &seen, &mut r),
        Err(Error::Limit)
    );
    let restored = Owner::from_bytes(&o.to_bytes()).unwrap();
    assert_eq!(restored.posters().len(), MAX_WRITERS);
    reader(&o);
}

#[test]
fn adr_0452_a_photo_post_is_read_opened_and_cleared_when_taken_back() {
    let mut r = rng(b"channel-photo");
    let mut o = Owner::create("News", "", &mut r).unwrap();
    let mut seen = reader(&o);
    seen.open_segment(o.public_key()).unwrap();
    let (photo, stored) = seal_photo(&[7; 64], b"picture", "image/jpeg", (4, 3)).unwrap();
    assert_eq!(open_photo(&photo, &stored).unwrap(), b"picture");
    let mut changed = stored.clone();
    changed[0] ^= 1;
    assert_eq!(open_photo(&photo, &changed), Err(Error::Refused));
    // Only still pictures within the size limit.
    assert!(seal_photo(&[7; 64], b"<svg/>", "image/svg+xml", (4, 3)).is_err());
    let big = vec![0; MAX_PHOTO_BYTES as usize + 1];
    assert_eq!(
        seal_photo(&[7; 64], &big, "image/jpeg", (4, 3)),
        Err(Error::TooLong)
    );

    // A photo needs no words; nothing needs neither.
    assert_eq!(o.post("", 1, &mut r), Err(Error::TooLong));
    let photos = vec![photo.clone()];
    let (id, post) = o.post_with("", &photos, 1_000, &mut r).unwrap();
    o.uploaded();
    seen.accept_event(&post).unwrap();
    assert_eq!(seen.posts()[0].photos, photos);
    let edit = o
        .edit_with(id, "a caption", &photos, 2_000, &mut r)
        .unwrap();
    o.uploaded();
    seen.accept_event(&edit).unwrap();
    assert_eq!(seen.posts()[0].text, "a caption");
    assert_eq!(seen.posts()[0].photos, photos);
    let gone = o.retract(id, 3_000, &mut r).unwrap();
    o.uploaded();
    seen.accept_event(&gone).unwrap();
    assert!(seen.posts()[0].photos.is_empty());
    assert_eq!(
        o.post_with("x", &vec![photo; MAX_PHOTOS + 1], 4_000, &mut r),
        Err(Error::Malformed)
    );
}

#[test]
fn adr_0444_a_second_device_posts_beside_the_first_and_one_removal_stops_both() {
    let mut r = rng(b"channel-poster-devices");
    let (mut o, mut first) = with_poster(&mut r);
    let seen = read(&o, &[], &[]);
    let (id, one) = first.post("from the phone", &seen, 1, &mut r).unwrap();
    first.uploaded();
    let mut seen = reader(&o);
    let mut second = Poster::join(&seen, "https://owner.example", OWN, &mut r).unwrap();
    let key_ref: [u8; 32] = second.key_ref().try_into().unwrap();
    seen = read(&o, &[], &[(&first, std::slice::from_ref(&one))]);
    o.add_writer(&key_ref, OWN, "Ana", Some("Ana R."), &seen, &mut r)
        .unwrap();
    let logs: [(&Poster, &[Vec<u8>]); 2] = [(&first, std::slice::from_ref(&one)), (&second, &[])];
    let seen = read(&o, &[], &logs);
    assert_eq!(first.status(&seen), PosterStatus::Listed);
    assert_eq!(second.status(&seen), PosterStatus::Listed);
    second.sync(&seen).unwrap();
    // The second device edits the first one's post: the same person, from the same Beacon.
    let edit = second
        .edit(id, "edited on the laptop", &seen, 2, &mut r)
        .unwrap();
    second.uploaded();
    let logs: [(&Poster, &[Vec<u8>]); 2] = [
        (&first, std::slice::from_ref(&one)),
        (&second, std::slice::from_ref(&edit)),
    ];
    let seen = read(&o, &[], &logs);
    assert_eq!(texts(&seen), ["edited on the laptop"]);
    // The name is the first device's choice for its own posts: none was given.
    assert_eq!(seen.posts()[0].name, None);
    o.remove_writer(&second.key_ref(), &seen, &mut r).unwrap();
    assert!(o.posters().is_empty());
}

#[test]
fn adr_0444_readers_see_a_posters_name_only_when_one_was_given() {
    let mut r = rng(b"channel-poster-name");
    let (mut o, mut p) = with_poster(&mut r);
    let (_, mine) = o.post("from the owner", 1, &mut r).unwrap();
    o.uploaded();
    let seen = read(&o, std::slice::from_ref(&mine), &[]);
    let (_, theirs) = p.post("hi", &seen, 2, &mut r).unwrap();
    p.uploaded();
    let logs: [(&Poster, &[Vec<u8>]); 1] = [(&p, std::slice::from_ref(&theirs))];
    let seen = read(&o, std::slice::from_ref(&mine), &logs);
    assert!(seen.posts().iter().all(|x| x.name.is_none()));
    let key_ref: [u8; 32] = p.key_ref().try_into().unwrap();
    for bad in ["", " Ana", "A\u{202e}na"] {
        assert_eq!(
            o.add_writer(&key_ref, OWN, "Ana", Some(bad), &seen, &mut r),
            Err(Error::Malformed)
        );
    }
    o.add_writer(&key_ref, OWN, "Ana", Some("Ana R."), &seen, &mut r)
        .unwrap();
    let seen = read(&o, std::slice::from_ref(&mine), &logs);
    let names: Vec<Option<String>> = seen.posts().into_iter().map(|x| x.name).collect();
    assert_eq!(names, [None, Some("Ana R.".to_string())]);
    assert_eq!(o.posters()[0].0.name.as_deref(), Some("Ana R."));
    // A removed poster's earlier posts keep the name.
    o.remove_writer(&p.key_ref(), &seen, &mut r).unwrap();
    let seen = read(&o, std::slice::from_ref(&mine), &logs);
    assert_eq!(seen.posts()[1].name.as_deref(), Some("Ana R."));
}

#[test]
fn adr_0365_a_follower_shows_a_name_to_the_owner_alone() {
    let mut rng = rng(b"followers");
    let mut owner = Owner::create("News", "", &mut rng).unwrap();
    let reader = Reader::open(
        owner.publication_id(),
        &owner.pin().unwrap(),
        owner.control_log(),
    )
    .unwrap();
    let id = [7u8; 32];
    let sealed = reader
        .seal_follower_name(&id, "Ana Cruz", &mut rng)
        .unwrap()
        .unwrap();
    assert!(sealed.len() < 2048);
    assert!(!sealed.windows(8).any(|w| w == b"Ana Cruz"));
    let short = reader
        .seal_follower_name(&id, "B", &mut rng)
        .unwrap()
        .unwrap();
    assert_eq!(
        short.len(),
        sealed.len(),
        "the length says nothing about the name"
    );
    assert_eq!(
        owner.open_follower_name(&id, &sealed).as_deref(),
        Some("Ana Cruz")
    );
    // Moved to another entry or another channel, or opened by someone else, it is nothing.
    assert_eq!(owner.open_follower_name(&[8u8; 32], &sealed), None);
    let other = Owner::create("Other", "", &mut rng).unwrap();
    assert_eq!(other.open_follower_name(&id, &sealed), None);
    assert!(
        reader
            .seal_follower_name(&id, " padded ", &mut rng)
            .is_err()
    );

    // A restored owner state derives the same key, and nothing is published twice.
    let restored = Owner::from_bytes(&owner.to_bytes()).unwrap();
    assert_eq!(
        restored.open_follower_name(&id, &sealed).as_deref(),
        Some("Ana Cruz")
    );
    let states = owner.control_log().len();
    owner.publish_follower_key(&mut rng).unwrap();
    assert_eq!(owner.control_log().len(), states);
}
