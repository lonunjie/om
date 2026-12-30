// SPDX-License-Identifier: MPL-2.0
//! Channels (ADR-0365): a Publication with its own account. Sans-IO: the caller fetches and stores bytes.
//!
//! A channel is two kinds of append-only log. The `control` log holds the genesis AccountControlState, its one device
//! credential and then each signed PublicationControlState. A `posts` log per signing key (a segment) holds the public
//! key and then signed events. [`Reader`] believes nothing until the genesis objects match the pin of the link.
//! [`Owner`] writes: it signs one event at a time, keeps the exact signed bytes until the upload is confirmed, and after
//! being loaded from storage refuses to sign until the logs have been read back.
//!
//! Signature and chain rules are the frozen ones of [`crate::publication`]; nothing here adds a wire object.
//!
//! Others may post too (ADR-0444). The owner lists each [`Writer`]'s key as current, with the Beacon that serves its log,
//! in the non-critical extension [`EXT_WRITERS`] of the control state. A [`Poster`] is the writing side of such a key.

use crate::attach::{self, AttachmentRef};
use crate::control;
use crate::crypto::binding::{Acs, Credential};
use crate::crypto::cbor::{self, V};
use crate::crypto::rng::arr32;
use crate::crypto::sig::{self, DeviceSigner, digest, ds_hash, ds_sig};
use crate::crypto::{PROFILE_V1, sha256};
use crate::events;
use crate::publication::{self, ControlState, Event, EventOutcome, Feed, Kind};
use rand_core::{CryptoRng, RngCore};
use std::collections::{BTreeMap, BTreeSet};

/// ADR-0365 decision 4.
pub const LBL_LINK: &str = "OM-PUBLICATION-LINK-v1";
const LBL_CONTROL_SIG: &str = "OM-PUBLICATION-CONTROL-SIG-v1";
const LBL_EVENT_SIG: &str = "OM-PUBLICATION-EVENT-SIG-v1";
const ROLE_PUBLICATION: u64 = 7;
const PRINCIPAL_ACCOUNT: u64 = 1;
/// Events one signing key may sign before the channel moves to the next key (ADR-0365 decision 3).
pub const SEGMENT_EVENTS: u64 = 500;
/// The frozen `[1*64 publication-signing-key-state]`: 64 keys, so at most 32,000 events.
pub const MAX_KEYS: usize = 64;
/// Genesis, one rotation per further key and some spare; bounds a reader's control state.
const MAX_CONTROL_STATES: usize = 128;
const MAX_OBJECT_BYTES: usize = 65536;
pub const MAX_TEXT_BYTES: usize = 16 * 1024;
/// Photos of one post that are signed or shown (ADR-0452). The frozen event allows 32 references.
pub const MAX_PHOTOS: usize = 4;
/// The most plaintext of one public photo: it is stored on a Beacon in pages and collected by every reader.
pub const MAX_PHOTO_BYTES: u64 = 1024 * 1024;
const PHOTO_TYPES: [&str; 3] = ["image/jpeg", "image/png", "image/webp"];
/// Posters listed as current at one time (ADR-0444 decision 9).
pub const MAX_WRITERS: usize = 16;
/// A Beacon address the owner lists. Keeps a control state well inside one page.
pub const MAX_LOCATION_BYTES: usize = 512;
const MAX_LABEL_BYTES: usize = 256;
pub const EXT_WRITERS: &str = "om.publication.writers.v1";

#[path = "channel_followers.rs"]
mod followers;
pub use followers::EXT_FOLLOWERS;

#[path = "channel_poster.rs"]
mod poster;
pub use poster::{Poster, PosterStatus};

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Malformed,
    /// The genesis objects are not the ones the link pins: the channel was replaced.
    PinMismatch,
    BadSignature,
    /// A control state or event that the Publication rules refuse.
    Refused,
    /// Too many control states or events for the frozen limits.
    Limit,
    /// The logs have not been read since this state was loaded, so the next sequence number is unknown.
    TipUnknown,
    /// A signed event is still waiting for its upload to be confirmed.
    Pending,
    /// The control state for a new key is still waiting for its upload, or the key must be rotated first.
    RotationNeeded,
    /// All 64 keys are used up: no more posts.
    Full,
    TooLong,
    UnknownPost,
}

/// `DS-HASH("OM-PUBLICATION-LINK-v1", publication_id || hash(genesis ACS) || hash(genesis PublicationControlState))`.
pub fn link_pin(
    publication_id: &[u8; 32],
    genesis_acs_hash: &[u8; 32],
    genesis_control_hash: &[u8; 32],
) -> [u8; 32] {
    ds_hash(
        LBL_LINK,
        &[
            publication_id.as_slice(),
            genesis_acs_hash,
            genesis_control_hash,
        ]
        .concat(),
    )
}

/// A public photo's reference: the frozen `attachment-ref` of a still picture within the size limit, without locations.
/// Where it is stored is not in it: its log on the post's Beacon is named by the ciphertext digest (ADR-0452).
pub fn photo_ref(encoded: &[u8]) -> Option<AttachmentRef> {
    let r = AttachmentRef::from_v(&cbor::decode(encoded).ok()?)?;
    (PHOTO_TYPES.contains(&r.media_type.as_str())
        && r.plaintext_size <= MAX_PHOTO_BYTES
        && r.width.is_some()
        && r.height.is_some())
    .then_some(r)
}

/// Encrypts a photo and makes its reference. `seed` is 64 fresh random bytes from the host: the content key and the
/// BlobID. Anyone who reads the post can open the photo; the Beacon holds bytes it does not need to understand.
pub fn seal_photo(
    seed: &[u8; 64],
    plaintext: &[u8],
    media_type: &str,
    (width, height): (u32, u32),
) -> Result<(Vec<u8>, Vec<u8>), Error> {
    if plaintext.is_empty() || plaintext.len() as u64 > MAX_PHOTO_BYTES {
        return Err(Error::TooLong);
    }
    let mut key = [0; 32];
    let mut blob_id = [0; 32];
    key.copy_from_slice(&seed[..32]);
    blob_id.copy_from_slice(&seed[32..]);
    let ciphertext = attach::seal(&key, &blob_id, plaintext);
    let r = AttachmentRef {
        blob_id,
        media_type: media_type.into(),
        plaintext_size: plaintext.len() as u64,
        ciphertext_digest: attach::ciphertext_digest(&ciphertext),
        key,
        locations: vec![],
        filename: None,
        width: Some(width),
        height: Some(height),
        duration_ms: None,
        read_cap: None,
    };
    let encoded = cbor::encode(&r.to_v());
    photo_ref(&encoded).ok_or(Error::Malformed)?;
    Ok((encoded, ciphertext))
}

/// The photo's bytes, only when they are exactly what the reference names.
pub fn open_photo(encoded: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, Error> {
    let r = photo_ref(encoded).ok_or(Error::Malformed)?;
    r.open(ciphertext).map_err(|_| Error::Refused)
}

/// The photo references of one event body that are shown. An unreadable one is left out.
fn photos_of(payload: &V) -> Vec<Vec<u8>> {
    let Ok(Ok(list)) = payload.get(1).map(V::a) else {
        return vec![];
    };
    list.iter()
        .map(cbor::encode)
        .filter(|r| photo_ref(r).is_some())
        .take(MAX_PHOTOS)
        .collect()
}

fn arr16<R: RngCore>(rng: &mut R) -> [u8; 16] {
    let mut out = [0; 16];
    rng.fill_bytes(&mut out);
    out
}

/// Body and entries of a SignedEnvelope.
fn open(signed: &[u8]) -> Result<(Vec<u8>, Vec<V>), Error> {
    if signed.len() > MAX_OBJECT_BYTES {
        return Err(Error::Limit);
    }
    let v = cbor::decode(signed).map_err(|_| Error::Malformed)?;
    let body = v
        .get(1)
        .and_then(V::b)
        .map_err(|_| Error::Malformed)?
        .to_vec();
    let entries = v
        .get(2)
        .and_then(V::a)
        .map_err(|_| Error::Malformed)?
        .to_vec();
    Ok((body, entries))
}

/// The one signature of an envelope, checked against `pk` for `(label, role, signer)`.
fn check_one(
    body: &[u8],
    entries: &[V],
    label: &str,
    role: u64,
    signer: &[u8],
    pk: &[u8],
) -> Result<(), Error> {
    let [e] = entries else {
        return Err(Error::BadSignature);
    };
    let field = |k| e.get(k).map_err(|_| Error::Malformed);
    if field(0)?.b().ok() != Some(signer)
        || field(1)?.u().ok() != Some(PROFILE_V1)
        || field(2)?.u().ok() != Some(role)
    {
        return Err(Error::BadSignature);
    }
    let signature = field(3)?.b().map_err(|_| Error::Malformed)?;
    sig::verify(
        pk,
        &ds_sig(label, PROFILE_V1, role, signer, body),
        signature,
    )
    .map_err(|_| Error::BadSignature)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Post {
    pub post_id: Vec<u8>,
    /// Display time of the first version seen.
    pub time_ms: u64,
    pub edited: bool,
    /// "Taken back by the channel". The text is dropped here; copies may remain elsewhere.
    pub retracted: bool,
    pub text: String,
    /// Encoded `attachment-ref`s of the post's photos (ADR-0452).
    pub photos: Vec<Vec<u8>>,
    /// The poster's key reference; `None` for the owner's own posts.
    pub writer: Option<Vec<u8>>,
    /// The name the poster asked readers to see; `None` unless they gave one and the owner kept it.
    pub name: Option<String>,
}

/// A key the owner lists for someone else (ADR-0444). Keys not listed are the owner's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Writer {
    pub key_ref: Vec<u8>,
    /// The Beacon that serves this key's log. `None`: nothing from this key is shown.
    pub location: Option<String>,
    /// For a retired key: the hash of its event at the last valid number.
    pub head: Option<[u8; 32]>,
    /// Shown to readers (ADR-0444 amendment 2026-12-30). A nickname by the ADR-0196 rule.
    pub name: Option<String>,
}

/// One event the channel's rules applied.
struct Applied {
    key_ref: Vec<u8>,
    seq: u64,
    hash: [u8; 32],
    post_id: Vec<u8>,
    kind: Kind,
    time_ms: u64,
    text: String,
    photos: Vec<Vec<u8>>,
}

/// The writers extension of one control state body. An unreadable extension or field reads as absent.
fn writers_of(body: &[u8]) -> BTreeMap<Vec<u8>, Writer> {
    let listed = || -> Option<BTreeMap<Vec<u8>, Writer>> {
        let v = cbor::decode(body).ok()?;
        let (_, entry) = v
            .opt(23)?
            .tm()
            .ok()?
            .iter()
            .find(|(n, _)| n == EXT_WRITERS)?;
        let out = entry.opt(1)?.opt(0)?.a().ok()?.iter().take(MAX_KEYS);
        Some(
            out.filter_map(|w| {
                let key_ref = w.opt(0)?.b32().ok()?.to_vec();
                let writer = Writer {
                    key_ref: key_ref.clone(),
                    location: w.opt(1).and_then(|l| l.t().ok()).map(String::from),
                    head: w.opt(2).and_then(|h| h.b32().ok()),
                    name: w
                        .opt(3)
                        .and_then(|n| n.t().ok())
                        .filter(|n| crate::state::valid_nickname(n))
                        .map(String::from),
                };
                Some((key_ref, writer))
            })
            .collect(),
        )
    };
    listed().unwrap_or_default()
}

/// Applies the next control state's list. A key once listed stays a poster's: a later state that omits it hides its
/// posts and never makes it the owner's.
fn merge_writers(all: &mut BTreeMap<Vec<u8>, Writer>, body: &[u8]) {
    let listed = writers_of(body);
    for w in all.values_mut() {
        if !listed.contains_key(&w.key_ref) {
            w.location = None;
            w.head = None;
        }
    }
    all.extend(listed);
}

/// A verified, pinned view of a channel.
pub struct Reader {
    id: [u8; 32],
    pin: [u8; 32],
    account: [u8; 32],
    device: Credential,
    feed: Feed,
    states: usize,
    name: String,
    description: String,
    /// Public keys of the segments loaded so far, by key reference.
    keys: BTreeMap<Vec<u8>, Vec<u8>>,
    writers: BTreeMap<Vec<u8>, Writer>,
    /// The owner's key for followers' names, from the newest control state.
    follower_key: Option<Vec<u8>>,
    /// Applied events in arrival order.
    log: Vec<Applied>,
    /// Per key: next sequence number and hash of the last event.
    tips: BTreeMap<Vec<u8>, (u64, [u8; 32])>,
}

impl Reader {
    /// `control` is the whole control log: genesis AccountControlState, its credential, then each signed
    /// PublicationControlState, oldest first. A genesis that does not match `pin` is refused.
    pub fn open(
        publication_id: [u8; 32],
        pin: &[u8; 32],
        control: &[Vec<u8>],
    ) -> Result<Self, Error> {
        let [acs_signed, credential, states @ ..] = control else {
            return Err(Error::Malformed);
        };
        let first = states.first().ok_or(Error::Malformed)?;
        let acs: Acs = control::verify_genesis(acs_signed, std::slice::from_ref(credential))
            .map_err(|_| Error::BadSignature)?;
        let genesis_state = {
            let (body, _) = open(first)?;
            ControlState::from_body(&body).map_err(|_| Error::Malformed)?
        };
        if link_pin(&publication_id, &acs.hash(), &genesis_state.hash) != *pin {
            return Err(Error::PinMismatch);
        }
        let owner = vec![(PRINCIPAL_ACCOUNT, acs.account_id.to_vec())];
        if genesis_state.version != 1
            || genesis_state.prev.is_some()
            || genesis_state.governance != owner
            || genesis_state.publisher != owner
        {
            return Err(Error::Refused);
        }
        let device = Credential::from_body(credential).map_err(|_| Error::Malformed)?;
        let mut reader = Reader {
            id: publication_id,
            pin: *pin,
            account: acs.account_id,
            device,
            feed: Feed::new(publication_id),
            states: 0,
            name: String::new(),
            description: String::new(),
            keys: BTreeMap::new(),
            writers: BTreeMap::new(),
            follower_key: None,
            log: Vec::new(),
            tips: BTreeMap::new(),
        };
        for state in states {
            reader.accept_control(state)?;
        }
        Ok(reader)
    }

    /// One more entry of the control log.
    pub fn accept_control(&mut self, signed: &[u8]) -> Result<(), Error> {
        let (body, entries) = open(signed)?;
        let state = ControlState::from_body(&body).map_err(|_| Error::Malformed)?;
        check_one(
            &body,
            &entries,
            LBL_CONTROL_SIG,
            sig::ROLE_CONTROLLER,
            &self.device.device_id,
            &self.device.signing_pk,
        )?;
        if self.states >= MAX_CONTROL_STATES {
            return Err(Error::Limit);
        }
        let approvers = [(PRINCIPAL_ACCOUNT, self.account.to_vec())];
        match self.feed.accept_control(state, &approvers) {
            Ok(publication::ControlOutcome::Duplicate) => Ok(()),
            Ok(publication::ControlOutcome::Accepted) => {
                self.states += 1;
                (self.name, self.description) = profile_of(&body)?;
                merge_writers(&mut self.writers, &body);
                self.follower_key = followers::key_of(&body);
                Ok(())
            }
            // One device signs, so two competing successors mean the channel's key is misused: stop advancing.
            _ => Err(Error::Refused),
        }
    }

    /// The channel's name and description, from the newest control state.
    pub fn profile(&self) -> (&str, &str) {
        (&self.name, &self.description)
    }

    /// The ConversationID of the discussion group the newest control state names (PUB-14): data only, it grants nothing
    /// either way.
    pub fn discussion(&self) -> Option<&[u8]> {
        self.feed.head()?.discussion.as_deref()
    }

    /// Key references the newest control state lists, in the order they were appointed: one per segment.
    pub fn segments(&self) -> Vec<Vec<u8>> {
        self.feed
            .head()
            .map(|h| h.keys.iter().map(|k| k.key_ref.clone()).collect())
            .unwrap_or_default()
    }

    /// The first entry of a `posts` log: the segment's public key.
    pub fn open_segment(&mut self, public_key: &[u8]) -> Result<(), Error> {
        let key_ref = sha256(&[public_key]).to_vec();
        if public_key.len() != sig::PK_LEN || !self.segments().contains(&key_ref) {
            return Err(Error::Refused);
        }
        self.keys.insert(key_ref, public_key.to_vec());
        Ok(())
    }

    /// One signed event of an opened segment, oldest first. Segments are read oldest first too.
    pub fn accept_event(&mut self, signed: &[u8]) -> Result<EventOutcome, Error> {
        let (body, entries) = open(signed)?;
        let event = Event::from_body(&body).map_err(|_| Error::Malformed)?;
        let pk = self
            .keys
            .get(&event.signing_key_ref)
            .ok_or(Error::Refused)?;
        check_one(
            &body,
            &entries,
            LBL_EVENT_SIG,
            ROLE_PUBLICATION,
            &event.signing_key_ref,
            pk,
        )?;
        if event.seq >= SEGMENT_EVENTS {
            return Err(Error::Limit);
        }
        let v = cbor::decode(&body).map_err(|_| Error::Malformed)?;
        let time_ms = v
            .get(4)
            .and_then(|c| c.get(0))
            .and_then(V::u)
            .map_err(|_| Error::Malformed)?;
        let text = match event.kind {
            Kind::Tombstone => String::new(),
            _ => v
                .get(6)
                .and_then(|b| b.get(0))
                .ok()
                .and_then(events::plain_text)
                .ok_or(Error::Malformed)?,
        };
        let photos = match event.kind {
            Kind::Tombstone => vec![],
            _ => v.get(6).map(photos_of).unwrap_or_default(),
        };
        let applied = Applied {
            key_ref: event.signing_key_ref.clone(),
            seq: event.seq,
            hash: event.hash,
            post_id: event.post_id.clone(),
            kind: event.kind,
            time_ms,
            text,
            photos,
        };
        let outcome = self.feed.accept_event(event).map_err(|_| Error::Refused)?;
        // A log is stored in order, so a held or equivocating event means the mirror changed it: not shown.
        if outcome == EventOutcome::Accepted {
            self.tips
                .insert(applied.key_ref.clone(), (applied.seq + 1, applied.hash));
            self.log.push(applied);
        }
        Ok(outcome)
    }

    /// One key's `posts` log: its public key, then its events oldest first. Returns how many events were not applied
    /// (duplicates included). Only that key's events count in it. Whatever is wrong in a poster's log stops that log
    /// alone (ADR-0444 decision 6).
    pub fn accept_segment(
        &mut self,
        public_key: &[u8],
        events: &[Vec<u8>],
    ) -> Result<usize, Error> {
        self.open_segment(public_key)?;
        let key_ref = sha256(&[public_key]).to_vec();
        let poster = self.writers.contains_key(&key_ref);
        let mut ignored = 0;
        for (i, signed) in events.iter().enumerate() {
            let own = open(signed)
                .and_then(|(body, _)| Event::from_body(&body).map_err(|_| Error::Malformed))
                .and_then(|e| {
                    if e.signing_key_ref == key_ref {
                        Ok(())
                    } else {
                        Err(Error::Refused)
                    }
                });
            match own.and_then(|()| self.accept_event(signed)) {
                Ok(EventOutcome::Accepted) => {}
                Ok(EventOutcome::Duplicate) => ignored += 1,
                Ok(_) if !poster => ignored += 1,
                Err(e) if !poster => return Err(e),
                _ => return Ok(ignored + events.len() - i),
            }
        }
        Ok(ignored)
    }

    /// The keys that are not the owner's, with where their logs are.
    pub fn writers(&self) -> impl Iterator<Item = &Writer> {
        self.writers.values()
    }

    /// True when the newest control state lists this key as one that may still sign.
    pub fn is_current(&self, key_ref: &[u8]) -> bool {
        self.feed
            .head()
            .and_then(|h| h.key(key_ref))
            .is_some_and(|k| k.status == publication::KeyStatus::Current)
    }

    /// The posts to show. With posters in the channel they are ordered by their authors' clocks, otherwise as signed.
    pub fn posts(&self) -> Vec<Post> {
        // A removed poster's log is shown only when it reaches the exact event the owner recorded.
        let reached: BTreeSet<&[u8]> = self
            .log
            .iter()
            .filter(|e| {
                self.writers.get(&e.key_ref).is_some_and(|w| {
                    w.head == Some(e.hash)
                        && self
                            .feed
                            .head()
                            .and_then(|h| h.key(&e.key_ref))
                            .is_some_and(|k| {
                                k.status
                                    == publication::KeyStatus::Revoked {
                                        last_valid_seq: e.seq,
                                    }
                            })
                })
            })
            .map(|e| e.key_ref.as_slice())
            .collect();
        let last = |key_ref: &[u8]| match self.feed.head().and_then(|h| h.key(key_ref))?.status {
            publication::KeyStatus::Current => None,
            publication::KeyStatus::Revoked { last_valid_seq } => Some(last_valid_seq),
        };
        let shown = |e: &&Applied| match self.writers.get(&e.key_ref) {
            None => true,
            Some(w) => {
                w.location.is_some()
                    && (self.is_current(&e.key_ref)
                        || (reached.contains(e.key_ref.as_slice())
                            && last(&e.key_ref).is_some_and(|l| e.seq <= l)))
            }
        };
        let order = self.segments();
        let mut events: Vec<&Applied> = self.log.iter().filter(shown).collect();
        events.sort_by_key(|e| (order.iter().position(|k| *k == e.key_ref), e.seq));
        let poster = |e: &Applied| self.writers.contains_key(&e.key_ref);
        let author = |key_ref: &[u8]| self.writers.get(key_ref).map(|w| w.location.as_deref());
        let named = |key_ref: &[u8]| self.writers.get(key_ref).and_then(|w| w.name.clone());
        let mixed = !self.writers.is_empty();
        if mixed {
            // Posts first, the owner's before anyone's, so a borrowed post id never replaces another's post; then edits
            // and retractions.
            events.sort_by_key(|e| (e.kind != Kind::Post, e.kind == Kind::Post && poster(e)));
        }
        let mut posts: Vec<Post> = Vec::new();
        let mut at: BTreeMap<&[u8], usize> = BTreeMap::new();
        for e in events {
            let writer = poster(e).then(|| e.key_ref.clone());
            let i = match at.get(e.post_id.as_slice()) {
                Some(&i) => {
                    // A poster changes only their own; the owner takes back any post and edits only the owner's.
                    let theirs = posts[i].writer.as_deref();
                    let allowed = match &writer {
                        Some(mine) => theirs.is_some_and(|t| author(t) == author(mine)),
                        None => e.kind == Kind::Tombstone || theirs.is_none(),
                    };
                    if !allowed {
                        continue;
                    }
                    i
                }
                // With posters, a change to a post that is not here shows nothing.
                None if mixed && e.kind != Kind::Post => continue,
                None => {
                    at.insert(e.post_id.as_slice(), posts.len());
                    posts.push(Post {
                        post_id: e.post_id.clone(),
                        time_ms: e.time_ms,
                        edited: false,
                        retracted: false,
                        text: String::new(),
                        photos: vec![],
                        name: writer.as_deref().and_then(named),
                        writer,
                    });
                    posts.len() - 1
                }
            };
            let post = &mut posts[i];
            match e.kind {
                Kind::Tombstone => {
                    post.retracted = true;
                    post.text.clear();
                    post.photos.clear();
                }
                _ if post.retracted => {}
                k => {
                    post.edited |= k == Kind::Edit;
                    post.text.clone_from(&e.text);
                    post.photos.clone_from(&e.photos);
                }
            }
        }
        if mixed {
            posts.sort_by_key(|p| p.time_ms);
        }
        posts
    }
}

fn profile_of(body: &[u8]) -> Result<(String, String), Error> {
    let v = cbor::decode(body).map_err(|_| Error::Malformed)?;
    let profile = v.get(5).map_err(|_| Error::Malformed)?;
    let name = profile
        .get(0)
        .and_then(V::t)
        .map_err(|_| Error::Malformed)?;
    let description = profile.opt(2).and_then(|d| d.t().ok()).unwrap_or("");
    Ok((name.into(), description.into()))
}

struct SigningKey {
    signer: DeviceSigner,
    public: Vec<u8>,
}

impl SigningKey {
    fn new(signer: DeviceSigner) -> Self {
        let public = signer.public();
        SigningKey { signer, public }
    }

    fn key_ref(&self) -> Vec<u8> {
        sha256(&[&self.public]).to_vec()
    }
}

/// The writing side, held on the one device that made the channel. Secret: [`Owner::to_bytes`] holds the keys, and the
/// caller stores it only in the encrypted vault.
pub struct Owner {
    publication_id: [u8; 32],
    account_id: [u8; 32],
    device_id: [u8; 16],
    device: DeviceSigner,
    key: SigningKey,
    /// The control log, as [`Reader::open`] takes it.
    control: Vec<Vec<u8>>,
    /// Next sequence number of the current key and the hash of its last event.
    next_seq: u64,
    last_hash: Option<[u8; 32]>,
    /// Posts that exist, so an edit or retraction names one of them.
    post_ids: BTreeSet<[u8; 16]>,
    /// The Beacon's publish capability of this channel (ADR-0365 decision 5): 32 random bytes, claimed by the first write
    /// and needed for every later one, so it is kept and backed up with the keys.
    publish_cap: [u8; 32],
    /// A signed event not yet confirmed as stored.
    pending: Option<Vec<u8>>,
    /// False after loading: the logs may be ahead of this state.
    tip_known: bool,
    /// The names the owner gave posters, by key reference. Never published.
    labels: BTreeMap<Vec<u8>, String>,
}

#[allow(clippy::too_many_arguments)] // the frozen PublicationControlState fields
fn state_body(
    publication_id: &[u8; 32],
    account_id: &[u8; 32],
    version: u64,
    prev: Option<[u8; 32]>,
    name: &str,
    description: &str,
    keys: &[(Vec<u8>, Option<u64>)],
    discussion: Option<&[u8]>,
    writers: &BTreeMap<Vec<u8>, Writer>,
    follower_key: Vec<u8>,
) -> Vec<u8> {
    let listed: Vec<V> = keys
        .iter()
        .filter_map(|(key_ref, _)| writers.get(key_ref))
        .map(|w| {
            let mut m = vec![(0, V::B(w.key_ref.clone()))];
            if let Some(l) = &w.location {
                m.push((1, V::T(l.clone())));
            }
            if let Some(h) = w.head {
                m.push((2, V::B(h.to_vec())));
            }
            if let Some(n) = &w.name {
                m.push((3, V::T(n.clone())));
            }
            V::M(m)
        })
        .collect();
    let owner = V::A(vec![V::M(vec![
        (0, V::U(PRINCIPAL_ACCOUNT)),
        (1, V::B(account_id.to_vec())),
    ])]);
    let mut profile = vec![(0, V::T(name.into()))];
    if !description.is_empty() {
        profile.push((2, V::T(description.into())));
    }
    let keys = keys
        .iter()
        .map(|(key_ref, last)| {
            let mut m = vec![(0, V::B(key_ref.clone()))];
            match last {
                None => m.push((1, V::U(1))),
                Some(seq) => m.extend([(1, V::U(2)), (2, V::U(*seq))]),
            }
            V::M(m)
        })
        .collect();
    let mut m = vec![
        (0, V::U(26)),
        (1, V::U(1)),
        (2, V::B(publication_id.to_vec())),
        (3, V::U(version)),
        (5, V::M(profile)),
        (6, owner.clone()),
        (7, V::A(keys)),
        (9, V::M(vec![(0, owner), (1, V::U(1))])),
    ];
    if let Some(p) = prev {
        m.push((4, digest(&p)));
    }
    if let Some(d) = discussion {
        m.push((8, V::B(d.to_vec())));
    }
    let entry = |value: V| V::M(vec![(0, V::Bool(false)), (1, V::M(vec![(0, value)]))]);
    let mut extensions = vec![(EXT_FOLLOWERS.to_string(), entry(V::B(follower_key)))];
    if !listed.is_empty() {
        extensions.push((EXT_WRITERS.into(), entry(V::A(listed))));
    }
    m.push((23, V::TM(extensions)));
    cbor::encode(&V::M(m))
}

fn sign_one<R: RngCore + CryptoRng>(
    body: Vec<u8>,
    label: &str,
    role: u64,
    signer_id: &[u8],
    signer: &DeviceSigner,
    rng: &mut R,
) -> Vec<u8> {
    let input = ds_sig(label, PROFILE_V1, role, signer_id, &body);
    let signature = signer.sign(&input, rng);
    sig::envelope(
        body,
        vec![sig::signature_entry(signer_id, PROFILE_V1, role, signature)],
    )
}

fn unchanged_keys(head: &ControlState) -> Vec<(Vec<u8>, Option<u64>)> {
    head.keys
        .iter()
        .map(|k| match k.status {
            publication::KeyStatus::Revoked { last_valid_seq } => {
                (k.key_ref.clone(), Some(last_valid_seq))
            }
            publication::KeyStatus::Current => (k.key_ref.clone(), None),
        })
        .collect()
}

/// The key list of `head` with the posters' keys in `old` retired at the last post `reader` holds.
fn retire(
    head: &ControlState,
    old: &BTreeSet<Vec<u8>>,
    writers: &mut BTreeMap<Vec<u8>, Writer>,
    reader: &Reader,
) -> Vec<(Vec<u8>, Option<u64>)> {
    unchanged_keys(head)
        .into_iter()
        .map(|(key_ref, last)| {
            if !old.contains(&key_ref) {
                return (key_ref, last);
            }
            let tip = reader.tips.get(&key_ref);
            if let Some(w) = writers.get_mut(&key_ref) {
                w.head = tip.map(|(_, h)| *h);
                if tip.is_none() {
                    w.location = None;
                }
            }
            let last = tip.map_or(0, |(n, _)| n.saturating_sub(1));
            (key_ref, Some(last))
        })
        .collect()
}

/// Where an event goes in its key's log.
struct EventAt<'a> {
    publication_id: &'a [u8; 32],
    key: &'a SigningKey,
    control_hash: [u8; 32],
    seq: u64,
    prev: Option<[u8; 32]>,
}

/// What one event says: its kind, post, text and photo references.
type Said<'a> = (Kind, [u8; 16], Option<&'a str>, &'a [Vec<u8>]);

/// The signed bytes of one PublicationEvent and the hash the next one chains to.
fn signed_event<R: RngCore + CryptoRng>(
    at: &EventAt<'_>,
    (kind, post_id, text, photos): Said<'_>,
    now_ms: u64,
    rng: &mut R,
) -> Result<(Vec<u8>, [u8; 32]), Error> {
    if text.is_some_and(|t| (t.is_empty() && photos.is_empty()) || t.len() > MAX_TEXT_BYTES) {
        return Err(Error::TooLong);
    }
    if photos.len() > MAX_PHOTOS || photos.iter().any(|p| photo_ref(p).is_none()) {
        return Err(Error::Malformed);
    }
    let key_ref = at.key.key_ref();
    let mut payload = match text {
        Some(t) => vec![(0, events::rich_text(t))],
        None => vec![],
    };
    if !photos.is_empty() {
        let refs = photos
            .iter()
            .map(|p| cbor::decode(p).map_err(|_| Error::Malformed))
            .collect::<Result<_, _>>()?;
        payload.push((1, V::A(refs)));
    }
    let mut m = vec![
        (0, V::U(27)),
        (1, V::U(1)),
        (2, V::B(at.publication_id.to_vec())),
        (3, V::B(post_id.to_vec())),
        (
            4,
            V::M(vec![
                (0, V::U(now_ms)),
                (1, V::U(0)),
                (2, V::B(key_ref.clone())),
            ]),
        ),
        (
            5,
            V::U(match kind {
                Kind::Post => 1,
                Kind::Edit => 2,
                Kind::Tombstone => 3,
            }),
        ),
        (6, V::M(payload)),
        (7, V::B(key_ref.clone())),
        (8, V::U(at.seq)),
        (10, digest(&at.control_hash)),
    ];
    if let Some(h) = at.prev {
        m.push((9, digest(&h)));
    }
    let body = cbor::encode(&V::M(m));
    // What a reader will refuse is never signed.
    Event::from_body(&body).map_err(|_| Error::Malformed)?;
    let hash = ds_hash(publication::LBL_EVENT_HASH, &body);
    let signed = sign_one(
        body,
        LBL_EVENT_SIG,
        ROLE_PUBLICATION,
        &key_ref,
        &at.key.signer,
        rng,
    );
    Ok((signed, hash))
}

/// The channel a stored writing state belongs to, the owner's or a poster's.
pub fn stored_publication_id(bytes: &[u8]) -> Result<[u8; 32], Error> {
    Owner::from_bytes(bytes)
        .map(|o| o.publication_id())
        .or_else(|_| Poster::from_bytes(bytes).map(|p| p.publication_id()))
}

fn valid_profile(name: &str, description: &str) -> Result<(), Error> {
    if name.is_empty() {
        return Err(Error::Malformed);
    }
    if name.len() > 256 || description.len() > 4096 {
        return Err(Error::TooLong);
    }
    Ok(())
}

impl Owner {
    /// A new account used for nothing else, its genesis states and the first signing key.
    pub fn create<R: RngCore + CryptoRng>(
        name: &str,
        description: &str,
        rng: &mut R,
    ) -> Result<Self, Error> {
        valid_profile(name, description)?;
        let publication_id = arr32(rng);
        let account_id = arr32(rng);
        let device_id = arr16(rng);
        let device = DeviceSigner::generate(rng);
        let credential = Credential {
            device_id,
            account_id,
            signing_pk: device.public(),
            // The credential shape requires an agreement key; a channel has no sessions, so its secret is never made.
            ik: arr32(rng),
            capabilities: vec![],
        };
        let acs = Acs {
            account_id,
            generation: 1,
            control: BTreeSet::from([device_id]),
            quarantined: BTreeSet::new(),
            messaging: BTreeSet::new(),
            revoked: BTreeSet::new(),
            credentials: vec![(device_id, credential.hash())],
            previous: None,
            constitutional: (1, None),
            recovery_commitment: None,
            min_profile: PROFILE_V1,
            key_epochs: vec![],
            transparency: None,
        };
        let key = SigningKey::new(DeviceSigner::generate(rng));
        let genesis = control::sign_acs(&acs.body(), &[(&device_id, &device)], rng);
        let state = state_body(
            &publication_id,
            &account_id,
            1,
            None,
            name,
            description,
            &[(key.key_ref(), None)],
            None,
            &BTreeMap::new(),
            // The key comes from `device` alone; see `Owner::follower_key`.
            followers::key_for(&device),
        );
        let state = sign_one(
            state,
            LBL_CONTROL_SIG,
            sig::ROLE_CONTROLLER,
            &device_id,
            &device,
            rng,
        );
        Ok(Owner {
            publication_id,
            account_id,
            device_id,
            device,
            key,
            control: vec![genesis, credential.body(), state],
            next_seq: 0,
            last_hash: None,
            post_ids: BTreeSet::new(),
            publish_cap: arr32(rng),
            pending: None,
            tip_known: true,
            labels: BTreeMap::new(),
        })
    }

    /// The channel's name and description.
    pub fn profile(&self) -> Result<(String, String), Error> {
        let (body, _) = open(self.control.last().ok_or(Error::Malformed)?)?;
        profile_of(&body)
    }

    pub fn tip_known(&self) -> bool {
        self.tip_known
    }

    /// For a host that has already read the logs back in this session and reloaded the state it then stored.
    pub fn assume_synced(&mut self) {
        self.tip_known = true;
    }

    pub fn publication_id(&self) -> [u8; 32] {
        self.publication_id
    }

    /// The capability the host sends with each upload and removal. A bearer secret: it goes to the channel's Beacon only.
    pub fn publish_cap(&self) -> &[u8; 32] {
        &self.publish_cap
    }

    pub fn pin(&self) -> Result<[u8; 32], Error> {
        let (body, _) = open(&self.control[2])?;
        let (acs, _) = open(&self.control[0])?;
        Ok(link_pin(
            &self.publication_id,
            &Acs::from_body(&acs).map_err(|_| Error::Malformed)?.hash(),
            &ds_hash(publication::LBL_CONTROL_HASH, &body),
        ))
    }

    /// The control log to upload.
    pub fn control_log(&self) -> &[Vec<u8>] {
        &self.control
    }

    /// The current segment's first entry.
    pub fn public_key(&self) -> &[u8] {
        &self.key.public
    }

    pub fn pending(&self) -> Option<&[u8]> {
        self.pending.as_deref()
    }

    /// The pending event is in the log.
    pub fn uploaded(&mut self) {
        self.pending = None;
    }

    pub fn needs_rotation(&self) -> bool {
        self.next_seq >= SEGMENT_EVENTS
    }

    fn head(&self) -> Result<ControlState, Error> {
        let (body, _) = open(self.control.last().ok_or(Error::Malformed)?)?;
        ControlState::from_body(&body).map_err(|_| Error::Malformed)
    }

    /// Retires the current key at its last sequence number and appoints a new one. The new control state is appended
    /// to [`Owner::control_log`]; the caller uploads it before the first event of the new segment.
    pub fn rotate<R: RngCore + CryptoRng>(&mut self, rng: &mut R) -> Result<(), Error> {
        if !self.tip_known {
            return Err(Error::TipUnknown);
        }
        if self.pending.is_some() {
            return Err(Error::Pending);
        }
        let head = self.head()?;
        if head.keys.len() >= MAX_KEYS {
            return Err(Error::Full);
        }
        // Every key but the newest is already retired; the newest is retired here.
        let mut keys = self.key_states(&head);
        let key = SigningKey::new(DeviceSigner::generate(rng));
        keys.push((key.key_ref(), None));
        let writers = self.writers_listed();
        self.push_state(&head, &keys, head.discussion.as_deref(), &writers, rng)?;
        self.key = key;
        self.next_seq = 0;
        self.last_hash = None;
        Ok(())
    }

    /// The discussion group the newest control state names.
    pub fn discussion(&self) -> Option<Vec<u8>> {
        self.head().ok()?.discussion
    }

    /// Names the channel's discussion group, or none (ADR-0439). Only the ConversationID goes into the signed state: it
    /// gives no one a way into the group and no right in it. A new control state is appended when this changes anything;
    /// the caller uploads it. States are kept back so that every remaining key can still be appointed.
    pub fn set_discussion<R: RngCore + CryptoRng>(
        &mut self,
        discussion: Option<&[u8; 32]>,
        rng: &mut R,
    ) -> Result<(), Error> {
        if !self.tip_known {
            return Err(Error::TipUnknown);
        }
        if self.pending.is_some() {
            return Err(Error::Pending);
        }
        let head = self.head()?;
        let discussion = discussion.map(<[u8; 32]>::as_slice);
        if head.discussion.as_deref() == discussion {
            return Ok(());
        }
        // The control log holds the account state and its credential before the control states.
        let writers = self.writers_listed();
        let current = self.current_writers(&head, &writers).count();
        self.room_for_states(head.keys.len(), current)?;
        // A retired key keeps its last valid number; the current ones stay current.
        let keys = unchanged_keys(&head);
        self.push_state(&head, &keys, discussion, &writers, rng)
    }

    /// Room for one more control state, keeping one for every key still to appoint and every poster still to remove.
    fn room_for_states(&self, keys: usize, current_writers: usize) -> Result<(), Error> {
        // The control log holds the account state and its credential before the control states.
        let states = self.control.len() - 2;
        if states + 1 + MAX_KEYS.saturating_sub(keys) + current_writers > MAX_CONTROL_STATES {
            return Err(Error::Limit);
        }
        Ok(())
    }

    fn writers_listed(&self) -> BTreeMap<Vec<u8>, Writer> {
        let mut all = BTreeMap::new();
        for signed in &self.control[2..] {
            if let Ok((body, _)) = open(signed) {
                merge_writers(&mut all, &body);
            }
        }
        all
    }

    fn current_writers<'a>(
        &self,
        head: &'a ControlState,
        writers: &'a BTreeMap<Vec<u8>, Writer>,
    ) -> impl Iterator<Item = &'a Writer> {
        head.keys
            .iter()
            .filter(|k| k.status == publication::KeyStatus::Current)
            .filter_map(|k| writers.get(&k.key_ref))
    }

    /// The posters who may post now, each with the name the owner gave them.
    pub fn posters(&self) -> Vec<(Writer, String)> {
        let Ok(head) = self.head() else {
            return Vec::new();
        };
        let writers = self.writers_listed();
        self.current_writers(&head, &writers)
            .map(|w| {
                let label = self.labels.get(&w.key_ref).cloned().unwrap_or_default();
                (w.clone(), label)
            })
            .collect()
    }

    /// Lets the holder of `key_ref` post, from their Beacon at `location` (ADR-0444). `reader` is this channel as read
    /// now. Another key at the same address is another device of that poster and stays, unless every number in it is
    /// used up: then it is retired at its last post. `name` is what readers see beside the posts. A new control state is
    /// appended; the caller uploads it.
    pub fn add_writer<R: RngCore + CryptoRng>(
        &mut self,
        key_ref: &[u8; 32],
        location: &str,
        label: &str,
        name: Option<&str>,
        reader: &Reader,
        rng: &mut R,
    ) -> Result<(), Error> {
        self.ready(reader)?;
        if location.is_empty()
            || location.chars().any(char::is_control)
            || name.is_some_and(|n| !crate::state::valid_nickname(n))
        {
            return Err(Error::Malformed);
        }
        if location.len() > MAX_LOCATION_BYTES || label.len() > MAX_LABEL_BYTES {
            return Err(Error::TooLong);
        }
        let head = self.head()?;
        let mut writers = self.writers_listed();
        if head.key(key_ref).is_some() {
            let listed = self
                .current_writers(&head, &writers)
                .any(|w| w.key_ref == key_ref && w.location.as_deref() == Some(location));
            if !listed {
                return Err(Error::Refused);
            }
            if let Some(w) = writers.get_mut(key_ref.as_slice())
                && w.name.as_deref() != name
            {
                w.name = name.map(String::from);
                self.room_for_states(head.keys.len(), writers.len())?;
                let keys = unchanged_keys(&head);
                self.push_state(&head, &keys, head.discussion.as_deref(), &writers, rng)?;
            }
            self.labels.insert(key_ref.to_vec(), label.into());
            return Ok(());
        }
        // A key whose log was not read keeps its place, so its posts are not hidden.
        let old: BTreeSet<Vec<u8>> = self
            .current_writers(&head, &writers)
            .filter(|w| w.location.as_deref() == Some(location))
            .filter(|w| {
                reader.keys.contains_key(&w.key_ref)
                    && reader
                        .tips
                        .get(&w.key_ref)
                        .is_some_and(|(next, _)| *next >= SEGMENT_EVENTS)
            })
            .map(|w| w.key_ref.clone())
            .collect();
        let current = self.current_writers(&head, &writers).count() - old.len();
        if current >= MAX_WRITERS {
            return Err(Error::Limit);
        }
        // One place stays free for the channel's own next key.
        if head.keys.len() + 2 > MAX_KEYS {
            return Err(Error::Full);
        }
        self.room_for_states(head.keys.len() + 1, current + 1)?;
        let mut keys = retire(&head, &old, &mut writers, reader);
        // The channel's own current key stays last.
        let own = keys
            .iter()
            .rposition(|(k, last)| last.is_none() && !writers.contains_key(k))
            .unwrap_or(keys.len());
        keys.insert(own, (key_ref.to_vec(), None));
        writers.insert(
            key_ref.to_vec(),
            Writer {
                key_ref: key_ref.to_vec(),
                location: Some(location.into()),
                head: None,
                name: name.map(String::from),
            },
        );
        self.push_state(&head, &keys, head.discussion.as_deref(), &writers, rng)?;
        self.labels.insert(key_ref.to_vec(), label.into());
        Ok(())
    }

    /// Stops a poster: every key of theirs is retired at the last post `reader` holds, and its hash is recorded so their
    /// log cannot be rewritten afterwards. With none read, nothing from the key is shown.
    pub fn remove_writer<R: RngCore + CryptoRng>(
        &mut self,
        key_ref: &[u8],
        reader: &Reader,
        rng: &mut R,
    ) -> Result<(), Error> {
        self.ready(reader)?;
        let head = self.head()?;
        let mut writers = self.writers_listed();
        let location = self
            .current_writers(&head, &writers)
            .find(|w| w.key_ref == key_ref)
            .ok_or(Error::Refused)?
            .location
            .clone();
        let old: BTreeSet<Vec<u8>> = self
            .current_writers(&head, &writers)
            .filter(|w| w.key_ref == key_ref || (location.is_some() && w.location == location))
            .map(|w| w.key_ref.clone())
            .collect();
        let keys = retire(&head, &old, &mut writers, reader);
        self.push_state(&head, &keys, head.discussion.as_deref(), &writers, rng)?;
        self.labels.retain(|k, _| !old.contains(k));
        Ok(())
    }

    fn ready(&self, reader: &Reader) -> Result<(), Error> {
        if !self.tip_known {
            return Err(Error::TipUnknown);
        }
        if self.pending.is_some() {
            return Err(Error::Pending);
        }
        if reader.id != self.publication_id {
            return Err(Error::Refused);
        }
        Ok(())
    }

    /// The key list of `head` with the channel's own current key retired at the last number it signed.
    fn key_states(&self, head: &ControlState) -> Vec<(Vec<u8>, Option<u64>)> {
        let writers = self.writers_listed();
        unchanged_keys(head)
            .into_iter()
            .map(|(key_ref, last)| match last {
                None if !writers.contains_key(&key_ref) => {
                    (key_ref, Some(self.next_seq.saturating_sub(1)))
                }
                last => (key_ref, last),
            })
            .collect()
    }

    /// Signs the successor of `head` with the same profile and appends it to the control log.
    fn push_state<R: RngCore + CryptoRng>(
        &mut self,
        head: &ControlState,
        keys: &[(Vec<u8>, Option<u64>)],
        discussion: Option<&[u8]>,
        writers: &BTreeMap<Vec<u8>, Writer>,
        rng: &mut R,
    ) -> Result<(), Error> {
        let (body, _) = open(self.control.last().ok_or(Error::Malformed)?)?;
        let (name, description) = profile_of(&body)?;
        let next = state_body(
            &self.publication_id,
            &self.account_id,
            head.version + 1,
            Some(head.hash),
            &name,
            &description,
            keys,
            discussion,
            writers,
            self.follower_key(),
        );
        let signed = sign_one(
            next,
            LBL_CONTROL_SIG,
            sig::ROLE_CONTROLLER,
            &self.device_id,
            &self.device,
            rng,
        );
        self.control.push(signed);
        Ok(())
    }

    /// Signs a new post. Returns its id and the exact bytes to append, also kept as [`Owner::pending`].
    pub fn post<R: RngCore + CryptoRng>(
        &mut self,
        text: &str,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<([u8; 16], Vec<u8>), Error> {
        self.post_with(text, &[], now_ms, rng)
    }

    /// A post with photos already stored on the channel's Beacon (ADR-0452).
    pub fn post_with<R: RngCore + CryptoRng>(
        &mut self,
        text: &str,
        photos: &[Vec<u8>],
        now_ms: u64,
        rng: &mut R,
    ) -> Result<([u8; 16], Vec<u8>), Error> {
        let id = arr16(rng);
        let signed = self.sign_event((Kind::Post, id, Some(text), photos), now_ms, rng)?;
        self.post_ids.insert(id);
        Ok((id, signed))
    }

    pub fn edit<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        text: &str,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        self.edit_with(post_id, text, &[], now_ms, rng)
    }

    /// An edit replaces the whole post, so the photos that stay are named again.
    pub fn edit_with<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        text: &str,
        photos: &[Vec<u8>],
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if !self.post_ids.contains(&post_id) {
            return Err(Error::UnknownPost);
        }
        self.sign_event((Kind::Edit, post_id, Some(text), photos), now_ms, rng)
    }

    pub fn retract<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if !self.post_ids.contains(&post_id) {
            return Err(Error::UnknownPost);
        }
        let signed = self.sign_event((Kind::Tombstone, post_id, None, &[]), now_ms, rng)?;
        self.post_ids.remove(&post_id);
        Ok(signed)
    }

    /// Takes back any post shown in the channel, a poster's too (ADR-0444 decision 6).
    pub fn retract_any<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if self.post_ids.contains(&post_id) {
            return self.retract(post_id, now_ms, rng);
        }
        let shown = reader.id == self.publication_id
            && reader
                .posts()
                .iter()
                .any(|p| p.post_id == post_id && p.writer.is_some() && !p.retracted);
        if !shown {
            return Err(Error::UnknownPost);
        }
        self.sign_event((Kind::Tombstone, post_id, None, &[]), now_ms, rng)
    }

    fn sign_event<R: RngCore + CryptoRng>(
        &mut self,
        said: Said<'_>,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if !self.tip_known {
            return Err(Error::TipUnknown);
        }
        if self.pending.is_some() {
            return Err(Error::Pending);
        }
        if self.key_lost() {
            return Err(Error::RotationNeeded);
        }
        if self.needs_rotation() {
            return Err(if self.head()?.keys.len() >= MAX_KEYS {
                Error::Full
            } else {
                Error::RotationNeeded
            });
        }
        let (signed, hash) = signed_event(
            &EventAt {
                publication_id: &self.publication_id,
                key: &self.key,
                control_hash: self.head()?.hash,
                seq: self.next_seq,
                prev: self.last_hash,
            },
            said,
            now_ms,
            rng,
        )?;
        self.next_seq += 1;
        self.last_hash = Some(hash);
        self.pending = Some(signed.clone());
        Ok(signed)
    }

    /// Reads the channel's own logs back (ADR-0365 decision 8). `reader` was opened from the control log on the Beacon
    /// with [`Owner::pin`] and holds every segment of its newest key list. Events the state did not know are adopted
    /// because they verified under the channel's own keys. A newer key this state has no secret for (made after the
    /// backup) is retired by the next [`Owner::rotate`], which this asks for.
    pub fn sync(&mut self, control: &[Vec<u8>], reader: &Reader) -> Result<(), Error> {
        let mine = self.head()?.version;
        let head = reader.feed.head().ok_or(Error::Refused)?;
        if reader.id != self.publication_id || head.version < mine {
            // A log behind what is already signed is a rollback; a lost upload is sent again from `control_log`.
            return Err(Error::Refused);
        }
        let current = head
            .keys
            .iter()
            .find(|k| {
                k.status == publication::KeyStatus::Current
                    && !reader.writers.contains_key(&k.key_ref)
            })
            .ok_or(Error::Refused)?;
        let (next_seq, last_hash) = match reader.tips.get(&current.key_ref) {
            Some((n, h)) => (*n, Some(*h)),
            None => (0, None),
        };
        if current.key_ref == self.key.key_ref() {
            // Without that segment the tip would read as zero and a used number would be signed again.
            if !reader.keys.contains_key(&current.key_ref) {
                return Err(Error::TipUnknown);
            }
            if let Some(pending) = &self.pending {
                let (body, _) = open(pending)?;
                let event = Event::from_body(&body).map_err(|_| Error::Malformed)?;
                if next_seq > event.seq {
                    self.pending = None;
                }
            }
            // A pending event the log lacks stays ours: its sequence number is taken.
            if self.pending.is_none() {
                if next_seq < self.next_seq {
                    return Err(Error::Refused);
                }
                self.next_seq = next_seq;
                self.last_hash = last_hash;
            }
        } else {
            self.pending = None;
            self.next_seq = next_seq;
            self.last_hash = last_hash;
        }
        self.control = control.to_vec();
        self.post_ids = reader
            .posts()
            .iter()
            .filter(|p| !p.retracted && p.writer.is_none())
            .filter_map(|p| p.post_id.as_slice().try_into().ok())
            .collect();
        self.tip_known = true;
        Ok(())
    }

    /// True when the newest key in the control log is not the one this state can sign with.
    pub fn key_lost(&self) -> bool {
        let writers = self.writers_listed();
        self.head().is_ok_and(|h| {
            h.keys.iter().any(|k| {
                k.status == publication::KeyStatus::Current
                    && k.key_ref != self.key.key_ref()
                    && !writers.contains_key(&k.key_ref)
            })
        })
    }

    /// Canonical bytes of the whole state, secrets included.
    pub fn to_bytes(&self) -> Vec<u8> {
        let seeds =
            |s: &DeviceSigner| V::A(vec![V::B(s.ed_seed.to_vec()), V::B(s.mldsa_seed.to_vec())]);
        let mut m = vec![
            (0, V::U(1)),
            (1, V::B(self.publication_id.to_vec())),
            (2, V::B(self.account_id.to_vec())),
            (3, V::B(self.device_id.to_vec())),
            (4, seeds(&self.device)),
            (5, seeds(&self.key.signer)),
            (6, V::A(self.control.iter().cloned().map(V::B).collect())),
            (7, V::U(self.next_seq)),
            (
                9,
                V::A(self.post_ids.iter().map(|p| V::B(p.to_vec())).collect()),
            ),
        ];
        if let Some(h) = self.last_hash {
            m.push((8, V::B(h.to_vec())));
        }
        if let Some(p) = &self.pending {
            m.push((10, V::B(p.clone())));
        }
        m.push((11, V::B(self.publish_cap.to_vec())));
        if !self.labels.is_empty() {
            let labels = self
                .labels
                .iter()
                .map(|(k, l)| V::A(vec![V::B(k.clone()), V::T(l.clone())]))
                .collect();
            m.push((12, V::A(labels)));
        }
        cbor::encode(&V::M(m))
    }

    /// Loads stored or restored state. It cannot sign until [`Owner::sync`]; a pending event's bytes are still there
    /// to be uploaded again.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        fn parse(v: &V) -> Result<Owner, crate::crypto::Error> {
            let seeds = |k| -> Result<DeviceSigner, crate::crypto::Error> {
                let a = v.get(k)?.a()?;
                let [e, m] = a else {
                    return Err(crate::crypto::Error::Binding("channel: two seeds"));
                };
                Ok(DeviceSigner {
                    ed_seed: e.b32()?,
                    mldsa_seed: m.b32()?,
                })
            };
            let id16 = |v: &V| -> Result<[u8; 16], crate::crypto::Error> {
                v.b()?
                    .try_into()
                    .map_err(|_| crate::crypto::Error::Binding("channel: id length"))
            };
            Ok(Owner {
                publication_id: v.get(1)?.b32()?,
                account_id: v.get(2)?.b32()?,
                device_id: id16(v.get(3)?)?,
                device: seeds(4)?,
                key: SigningKey::new(seeds(5)?),
                control: v
                    .get(6)?
                    .a()?
                    .iter()
                    .map(|c| c.b().map(<[u8]>::to_vec))
                    .collect::<Result<_, _>>()?,
                next_seq: v.get(7)?.u()?,
                last_hash: v.opt(8).map(V::b32).transpose()?,
                post_ids: v.get(9)?.a()?.iter().map(id16).collect::<Result<_, _>>()?,
                pending: v.opt(10).map(|p| p.b().map(<[u8]>::to_vec)).transpose()?,
                publish_cap: v.get(11)?.b32()?,
                tip_known: false,
                labels: v
                    .opt(12)
                    .map(V::a)
                    .transpose()?
                    .unwrap_or_default()
                    .iter()
                    .map(|l| {
                        let [k, name] = l.a()? else {
                            return Err(crate::crypto::Error::Binding("channel: label"));
                        };
                        Ok((k.b()?.to_vec(), name.t()?.to_string()))
                    })
                    .collect::<Result<_, _>>()?,
            })
        }
        let v = cbor::decode(bytes).map_err(|_| Error::Malformed)?;
        if v.get(0).and_then(V::u).ok() != Some(1) {
            return Err(Error::Malformed);
        }
        let owner = parse(&v).map_err(|_| Error::Malformed)?;
        if owner.control.len() < 3 {
            return Err(Error::Malformed);
        }
        Ok(owner)
    }
}

#[cfg(test)]
#[path = "channel_tests.rs"]
mod tests;
