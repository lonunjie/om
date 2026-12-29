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
}

/// A verified, pinned view of a channel.
pub struct Reader {
    id: [u8; 32],
    account: [u8; 32],
    device: Credential,
    feed: Feed,
    states: usize,
    name: String,
    description: String,
    /// Public keys of the segments loaded so far, by key reference.
    keys: BTreeMap<Vec<u8>, Vec<u8>>,
    posts: Vec<Post>,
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
            account: acs.account_id,
            device,
            feed: Feed::new(publication_id),
            states: 0,
            name: String::new(),
            description: String::new(),
            keys: BTreeMap::new(),
            posts: Vec::new(),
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
        let (key_ref, seq, hash) = (event.signing_key_ref.clone(), event.seq, event.hash);
        let (post_id, kind) = (event.post_id.clone(), event.kind);
        let outcome = self.feed.accept_event(event).map_err(|_| Error::Refused)?;
        // A log is stored in order, so a held or equivocating event means the mirror changed it: not shown.
        if outcome == EventOutcome::Accepted {
            self.tips.insert(key_ref, (seq + 1, hash));
            let at = self.posts.iter().position(|p| p.post_id == post_id);
            let i = at.unwrap_or_else(|| {
                self.posts.push(Post {
                    post_id,
                    time_ms,
                    edited: false,
                    retracted: false,
                    text: String::new(),
                });
                self.posts.len() - 1
            });
            let post = &mut self.posts[i];
            match kind {
                Kind::Tombstone => {
                    post.retracted = true;
                    post.text.clear();
                }
                _ if post.retracted => {}
                k => {
                    post.edited |= k == Kind::Edit;
                    post.text = text;
                }
            }
        }
        Ok(outcome)
    }

    /// Posts in the order they were first seen.
    pub fn posts(&self) -> &[Post] {
        &self.posts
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
) -> Vec<u8> {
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
        self.push_state(&head, &keys, head.discussion.as_deref(), rng)?;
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
        let states = self.control.len() - 2;
        if states + 1 + MAX_KEYS.saturating_sub(head.keys.len()) > MAX_CONTROL_STATES {
            return Err(Error::Limit);
        }
        // A retired key keeps its last valid number; the current one stays current.
        let keys = head
            .keys
            .iter()
            .map(|k| match k.status {
                publication::KeyStatus::Revoked { last_valid_seq } => {
                    (k.key_ref.clone(), Some(last_valid_seq))
                }
                publication::KeyStatus::Current => (k.key_ref.clone(), None),
            })
            .collect::<Vec<_>>();
        self.push_state(&head, &keys, discussion, rng)
    }

    /// The key list of `head` with the current key retired at the last number it signed.
    fn key_states(&self, head: &ControlState) -> Vec<(Vec<u8>, Option<u64>)> {
        head.keys
            .iter()
            .map(|k| match k.status {
                publication::KeyStatus::Revoked { last_valid_seq } => {
                    (k.key_ref.clone(), Some(last_valid_seq))
                }
                publication::KeyStatus::Current => {
                    (k.key_ref.clone(), Some(self.next_seq.saturating_sub(1)))
                }
            })
            .collect()
    }

    /// Signs the successor of `head` with the same profile and appends it to the control log.
    fn push_state<R: RngCore + CryptoRng>(
        &mut self,
        head: &ControlState,
        keys: &[(Vec<u8>, Option<u64>)],
        discussion: Option<&[u8]>,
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
        let id = arr16(rng);
        let signed = self.sign_event(Kind::Post, id, Some(text), now_ms, rng)?;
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
        if !self.post_ids.contains(&post_id) {
            return Err(Error::UnknownPost);
        }
        self.sign_event(Kind::Edit, post_id, Some(text), now_ms, rng)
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
        let signed = self.sign_event(Kind::Tombstone, post_id, None, now_ms, rng)?;
        self.post_ids.remove(&post_id);
        Ok(signed)
    }

    fn sign_event<R: RngCore + CryptoRng>(
        &mut self,
        kind: Kind,
        post_id: [u8; 16],
        text: Option<&str>,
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
        if text.is_some_and(|t| t.is_empty() || t.len() > MAX_TEXT_BYTES) {
            return Err(Error::TooLong);
        }
        let key_ref = self.key.key_ref();
        let payload = match text {
            Some(t) => vec![(0, events::rich_text(t))],
            None => vec![],
        };
        let mut m = vec![
            (0, V::U(27)),
            (1, V::U(1)),
            (2, V::B(self.publication_id.to_vec())),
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
            (8, V::U(self.next_seq)),
            (10, digest(&self.head()?.hash)),
        ];
        if let Some(h) = self.last_hash {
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
            &self.key.signer,
            rng,
        );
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
            .find(|k| k.status == publication::KeyStatus::Current)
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
            .posts
            .iter()
            .filter(|p| !p.retracted)
            .filter_map(|p| p.post_id.as_slice().try_into().ok())
            .collect();
        self.tip_known = true;
        Ok(())
    }

    /// True when the newest key in the control log is not the one this state can sign with.
    pub fn key_lost(&self) -> bool {
        self.head().is_ok_and(|h| {
            h.keys.iter().any(|k| {
                k.status == publication::KeyStatus::Current && k.key_ref != self.key.key_ref()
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
