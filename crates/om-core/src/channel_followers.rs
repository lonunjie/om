// SPDX-License-Identifier: MPL-2.0
//! A follower's name for the owner alone (ADR-0365 amendment 2026-12-30). The owner publishes an HPKE key in the
//! non-critical extension [`EXT_FOLLOWERS`] of the control state; a follower who chose to show their name seals it to
//! that key, bound to this channel and to the random id its entry is kept under. The channel's Beacon keeps the sealed
//! bytes and cannot read them. The key comes from the channel's controller key, so a restore has it again.

use super::{Error, Owner, Reader};
use crate::crypto::cbor::{self, V};
use crate::crypto::sig::{DeviceSigner, ds_hash};
use crate::crypto::{PROFILE_V1, hpke};
use rand_core::{CryptoRng, RngCore};

pub const EXT_FOLLOWERS: &str = "om.publication.followers.v1";
const LBL_KEY: &str = "OM-PUBLICATION-FOLLOWER-KEY-v1";
const LBL_NAME: &str = "OM-PUBLICATION-FOLLOWER-NAME-v1";
/// A name of 64 characters fits; every sealed name has this length, so it says nothing about the name's.
const PADDED: usize = 2 + 256;

fn key_pair(device: &DeviceSigner) -> ([u8; 32], Vec<u8>) {
    let seeds = [device.ed_seed.as_slice(), device.mldsa_seed.as_slice()].concat();
    hpke::derive_key_pair(&ds_hash(LBL_KEY, &seeds))
}

/// The public key the owner of `device` publishes.
pub(super) fn key_for(device: &DeviceSigner) -> Vec<u8> {
    key_pair(device).1
}

/// The follower key of one control state body, if it has a usable one.
pub(super) fn key_of(body: &[u8]) -> Option<Vec<u8>> {
    let v = cbor::decode(body).ok()?;
    let (_, entry) = v
        .opt(23)?
        .tm()
        .ok()?
        .iter()
        .find(|(n, _)| n == EXT_FOLLOWERS)?;
    let pk = entry.opt(1)?.opt(0)?.b().ok()?;
    (pk.len() == hpke::NPK).then(|| pk.to_vec())
}

fn info(publication_id: &[u8; 32], follower: &[u8; 32]) -> Vec<u8> {
    cbor::encode(&V::A(vec![
        V::T(LBL_NAME.into()),
        V::U(PROFILE_V1),
        V::B(publication_id.to_vec()),
        V::B(follower.to_vec()),
    ]))
}

impl Reader {
    /// `name` sealed to the owner. `None`: the owner published no key yet, so only the count can include this follower.
    pub fn seal_follower_name<R: RngCore + CryptoRng>(
        &self,
        follower: &[u8; 32],
        name: &str,
        rng: &mut R,
    ) -> Result<Option<Vec<u8>>, Error> {
        if !crate::state::valid_nickname(name) {
            return Err(Error::Malformed);
        }
        let Some(pk) = &self.follower_key else {
            return Ok(None);
        };
        let mut randomness = [0u8; 64];
        rng.fill_bytes(&mut randomness);
        let (secret, mut sealed) =
            hpke::encaps_derand(pk, &randomness).map_err(|_| Error::Malformed)?;
        let mut plain = [0u8; PADDED];
        // A valid nickname is at most 64 characters of at most 4 bytes each.
        let n = u16::try_from(name.len()).map_err(|_| Error::Malformed)?;
        plain[..2].copy_from_slice(&n.to_be_bytes());
        plain[2..2 + name.len()].copy_from_slice(name.as_bytes());
        let mut context = hpke::key_schedule(&secret, &info(&self.id, follower));
        sealed.extend(context.seal(&[], &plain));
        Ok(Some(sealed))
    }
}

impl Owner {
    pub(super) fn follower_key(&self) -> Vec<u8> {
        key_for(&self.device)
    }

    /// False for a channel made before followers: [`Owner::publish_follower_key`] adds the key.
    pub fn follower_key_published(&self) -> bool {
        self.control
            .last()
            .and_then(|s| super::open(s).ok())
            .is_some_and(|(body, _)| key_of(&body).is_some())
    }

    /// Appends a control state that carries the follower key, unless the newest one already does. The caller uploads it.
    pub fn publish_follower_key<R: RngCore + CryptoRng>(
        &mut self,
        rng: &mut R,
    ) -> Result<(), Error> {
        if self.follower_key_published() {
            return Ok(());
        }
        let head = self.head()?;
        let discussion = self.discussion();
        let writers = self.writers_listed();
        self.push_state(
            &head,
            &super::unchanged_keys(&head),
            discussion.as_deref(),
            &writers,
            rng,
        )
    }

    /// The name a follower sealed, or `None` if it is not for this channel and entry or is not a name.
    pub fn open_follower_name(&self, follower: &[u8; 32], sealed: &[u8]) -> Option<String> {
        if sealed.len() <= hpke::NENC {
            return None;
        }
        let (enc, ciphertext) = sealed.split_at(hpke::NENC);
        let secret = hpke::decaps(&key_pair(&self.device).0, enc).ok()?;
        let mut context = hpke::key_schedule(&secret, &info(&self.publication_id(), follower));
        let plain = context.open(&[], ciphertext).ok()?;
        if plain.len() != PADDED {
            return None;
        }
        let n = usize::from(u16::from_be_bytes([plain[0], plain[1]]));
        let name = std::str::from_utf8(plain.get(2..2 + n)?).ok()?;
        crate::state::valid_nickname(name).then(|| name.to_string())
    }
}
