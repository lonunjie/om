// SPDX-License-Identifier: MPL-2.0
//! A poster's side of a channel someone else owns (ADR-0444): a signing key made on this device, whose log is kept on
//! this person's own Beacon.

use super::*;

/// Where this device's key stands in the channel as read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PosterStatus {
    /// The owner has not listed the key.
    Waiting,
    Listed,
    /// Listed, with every number used: the owner has to add a new key.
    Full,
    /// The owner stopped it.
    Removed,
}

/// Secret: [`Poster::to_bytes`] holds the signing key, and the caller stores it only in the encrypted vault.
pub struct Poster {
    publication_id: [u8; 32],
    pin: [u8; 32],
    key: SigningKey,
    publish_cap: [u8; 32],
    pub(super) next_seq: u64,
    pub(super) last_hash: Option<[u8; 32]>,
    post_ids: BTreeSet<[u8; 16]>,
    pending: Option<Vec<u8>>,
    tip_known: bool,
    /// The owner's Beacon, where the channel is read.
    channel_beacon: String,
    /// This person's Beacon, where their posts are kept.
    own_beacon: String,
}

impl Poster {
    /// A new key for the channel `reader` holds. Nothing is published until the owner lists it.
    pub fn join<R: RngCore + CryptoRng>(
        reader: &Reader,
        channel_beacon: &str,
        own_beacon: &str,
        rng: &mut R,
    ) -> Result<Self, Error> {
        let fits = |l: &str| {
            !l.is_empty() && l.len() <= MAX_LOCATION_BYTES && !l.chars().any(char::is_control)
        };
        if !fits(channel_beacon) || !fits(own_beacon) {
            return Err(Error::Malformed);
        }
        Ok(Poster {
            publication_id: reader.id,
            pin: reader.pin,
            key: SigningKey::new(DeviceSigner::generate(rng)),
            publish_cap: arr32(rng),
            next_seq: 0,
            last_hash: None,
            post_ids: BTreeSet::new(),
            pending: None,
            tip_known: true,
            channel_beacon: channel_beacon.into(),
            own_beacon: own_beacon.into(),
        })
    }

    pub fn publication_id(&self) -> [u8; 32] {
        self.publication_id
    }

    pub fn pin(&self) -> [u8; 32] {
        self.pin
    }

    /// What the owner is asked to list.
    pub fn key_ref(&self) -> Vec<u8> {
        self.key.key_ref()
    }

    /// The first entry of this key's log.
    pub fn public_key(&self) -> &[u8] {
        &self.key.public
    }

    pub fn publish_cap(&self) -> &[u8; 32] {
        &self.publish_cap
    }

    pub fn channel_beacon(&self) -> &str {
        &self.channel_beacon
    }

    pub fn own_beacon(&self) -> &str {
        &self.own_beacon
    }

    pub fn pending(&self) -> Option<&[u8]> {
        self.pending.as_deref()
    }

    pub fn uploaded(&mut self) {
        self.pending = None;
    }

    pub fn tip_known(&self) -> bool {
        self.tip_known
    }

    pub fn assume_synced(&mut self) {
        self.tip_known = true;
    }

    #[cfg(test)]
    pub(super) fn key_for_test(&self) -> &SigningKey {
        &self.key
    }

    fn own(&self, reader: &Reader) -> Result<(), Error> {
        if reader.id != self.publication_id || reader.pin != self.pin {
            return Err(Error::Refused);
        }
        Ok(())
    }

    pub fn status(&self, reader: &Reader) -> PosterStatus {
        let key_ref = self.key.key_ref();
        let listed = reader
            .writers
            .get(&key_ref)
            .is_some_and(|w| w.location.as_deref() == Some(self.own_beacon.as_str()));
        match reader.feed.head().and_then(|h| h.key(&key_ref)) {
            None => PosterStatus::Waiting,
            Some(k) if k.status != publication::KeyStatus::Current => PosterStatus::Removed,
            Some(_) if !listed => PosterStatus::Waiting,
            Some(_) if self.next_seq >= SEGMENT_EVENTS => PosterStatus::Full,
            Some(_) => PosterStatus::Listed,
        }
    }

    /// A new key to ask with, after being removed or using every number. Earlier posts stay this person's: the same
    /// Beacon serves them.
    pub fn renew<R: RngCore + CryptoRng>(&mut self, rng: &mut R) {
        self.key = SigningKey::new(DeviceSigner::generate(rng));
        self.next_seq = 0;
        self.last_hash = None;
        self.pending = None;
        self.tip_known = true;
    }

    pub fn post<R: RngCore + CryptoRng>(
        &mut self,
        text: &str,
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<([u8; 16], Vec<u8>), Error> {
        self.post_with(text, &[], reader, now_ms, rng)
    }

    /// A post with photos already stored on this device's Beacon (ADR-0452).
    pub fn post_with<R: RngCore + CryptoRng>(
        &mut self,
        text: &str,
        photos: &[Vec<u8>],
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<([u8; 16], Vec<u8>), Error> {
        let id = arr16(rng);
        let signed = self.sign(reader, (Kind::Post, id, Some(text), photos), now_ms, rng)?;
        self.post_ids.insert(id);
        Ok((id, signed))
    }

    pub fn edit<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        text: &str,
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        self.edit_with(post_id, text, &[], reader, now_ms, rng)
    }

    pub fn edit_with<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        text: &str,
        photos: &[Vec<u8>],
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if !self.post_ids.contains(&post_id) {
            return Err(Error::UnknownPost);
        }
        self.sign(
            reader,
            (Kind::Edit, post_id, Some(text), photos),
            now_ms,
            rng,
        )
    }

    pub fn retract<R: RngCore + CryptoRng>(
        &mut self,
        post_id: [u8; 16],
        reader: &Reader,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        if !self.post_ids.contains(&post_id) {
            return Err(Error::UnknownPost);
        }
        let signed = self.sign(reader, (Kind::Tombstone, post_id, None, &[]), now_ms, rng)?;
        self.post_ids.remove(&post_id);
        Ok(signed)
    }

    fn sign<R: RngCore + CryptoRng>(
        &mut self,
        reader: &Reader,
        event: Said<'_>,
        now_ms: u64,
        rng: &mut R,
    ) -> Result<Vec<u8>, Error> {
        self.own(reader)?;
        if !self.tip_known {
            return Err(Error::TipUnknown);
        }
        if self.pending.is_some() {
            return Err(Error::Pending);
        }
        match self.status(reader) {
            PosterStatus::Listed => {}
            PosterStatus::Full => return Err(Error::RotationNeeded),
            PosterStatus::Waiting | PosterStatus::Removed => return Err(Error::Refused),
        }
        let (signed, hash) = signed_event(
            &EventAt {
                publication_id: &self.publication_id,
                key: &self.key,
                control_hash: reader.feed.head().ok_or(Error::Refused)?.hash,
                seq: self.next_seq,
                prev: self.last_hash,
            },
            event,
            now_ms,
            rng,
        )?;
        self.next_seq += 1;
        self.last_hash = Some(hash);
        self.pending = Some(signed.clone());
        Ok(signed)
    }

    /// Reads this device's log back before it signs. `reader` holds the channel with the log of this key when the owner
    /// lists it, even an empty one. Numbers the log already uses are never signed again.
    pub fn sync(&mut self, reader: &Reader) -> Result<(), Error> {
        self.own(reader)?;
        let key_ref = self.key.key_ref();
        if matches!(
            self.status(reader),
            PosterStatus::Listed | PosterStatus::Full
        ) {
            if !reader.keys.contains_key(&key_ref) {
                return Err(Error::TipUnknown);
            }
            let (next_seq, last_hash) = match reader.tips.get(&key_ref) {
                Some((n, h)) => (*n, Some(*h)),
                None => (0, None),
            };
            if let Some(pending) = &self.pending {
                let (body, _) = open(pending)?;
                let event = Event::from_body(&body).map_err(|_| Error::Malformed)?;
                if next_seq > event.seq {
                    self.pending = None;
                }
            }
            if self.pending.is_none() {
                if next_seq < self.next_seq {
                    return Err(Error::Refused);
                }
                self.next_seq = next_seq;
                self.last_hash = last_hash;
            }
        }
        for post in reader.posts() {
            let mine = post.writer.as_ref().is_some_and(|k| {
                reader
                    .writers
                    .get(k)
                    .is_some_and(|w| w.location.as_deref() == Some(self.own_beacon.as_str()))
            });
            if let Ok(id) = <[u8; 16]>::try_from(post.post_id.as_slice())
                && mine
            {
                if post.retracted {
                    self.post_ids.remove(&id);
                } else {
                    self.post_ids.insert(id);
                }
            }
        }
        self.tip_known = true;
        Ok(())
    }

    /// Canonical bytes of the whole state, secrets included. The leading tag 2 tells it from an owner's.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut m = vec![
            (0, V::U(2)),
            (1, V::B(self.publication_id.to_vec())),
            (2, V::B(self.pin.to_vec())),
            (
                3,
                V::A(vec![
                    V::B(self.key.signer.ed_seed.to_vec()),
                    V::B(self.key.signer.mldsa_seed.to_vec()),
                ]),
            ),
            (4, V::B(self.publish_cap.to_vec())),
            (5, V::U(self.next_seq)),
            (
                7,
                V::A(self.post_ids.iter().map(|p| V::B(p.to_vec())).collect()),
            ),
            (9, V::T(self.channel_beacon.clone())),
            (10, V::T(self.own_beacon.clone())),
        ];
        if let Some(h) = self.last_hash {
            m.push((6, V::B(h.to_vec())));
        }
        if let Some(p) = &self.pending {
            m.push((8, V::B(p.clone())));
        }
        cbor::encode(&V::M(m))
    }

    /// Loads stored or restored state. It cannot sign until [`Poster::sync`].
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        fn parse(v: &V) -> Result<Poster, crate::crypto::Error> {
            let [ed, mldsa] = v.get(3)?.a()? else {
                return Err(crate::crypto::Error::Binding("channel: two seeds"));
            };
            let id16 = |v: &V| -> Result<[u8; 16], crate::crypto::Error> {
                v.b()?
                    .try_into()
                    .map_err(|_| crate::crypto::Error::Binding("channel: id length"))
            };
            Ok(Poster {
                publication_id: v.get(1)?.b32()?,
                pin: v.get(2)?.b32()?,
                key: SigningKey::new(DeviceSigner {
                    ed_seed: ed.b32()?,
                    mldsa_seed: mldsa.b32()?,
                }),
                publish_cap: v.get(4)?.b32()?,
                next_seq: v.get(5)?.u()?,
                last_hash: v.opt(6).map(V::b32).transpose()?,
                post_ids: v.get(7)?.a()?.iter().map(id16).collect::<Result<_, _>>()?,
                pending: v.opt(8).map(|p| p.b().map(<[u8]>::to_vec)).transpose()?,
                tip_known: false,
                channel_beacon: v.get(9)?.t()?.into(),
                own_beacon: v.get(10)?.t()?.into(),
            })
        }
        let v = cbor::decode(bytes).map_err(|_| Error::Malformed)?;
        if v.get(0).and_then(V::u).ok() != Some(2) {
            return Err(Error::Malformed);
        }
        parse(&v).map_err(|_| Error::Malformed)
    }
}
