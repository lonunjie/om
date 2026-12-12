// SPDX-License-Identifier: MPL-2.0
//! Group-call key handling (ADR-0293, wire frozen 2026-12-12). Pure functions and small state types: the join key,
//! the per-pair chain, the per-generation sender key and its wraps, the SFrame key id and base key, and the receiver's
//! acceptance rules. Signalling, storage and the media host use these; nothing here sends anything.
//!
//! Labels and constructions are the registry's (`spec/registries/om-domain-separation.json`, `OM-CALL-GROUP-*`).
//! Known answers are cross-checked by an independent Python implementation
//! (`verification/prototypes/call-wire/group_keys_kat.py`, `verification/vectors/call-group-keys-kat.json`).

use crate::crypto::{
    Error as CryptoError, PROFILE_V1,
    cbor::{self, V},
    hpke,
    kdf::{hkdf_sha256, hmac_sha256},
    rng::RngCore,
    sig::{digest, ds_hash},
};
use chacha20poly1305::ChaCha20Poly1305;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use std::collections::BTreeSet;
use zeroize::Zeroizing;

pub(crate) const JOIN_KEY_HASH: &str = "OM-CALL-GROUP-JOIN-KEY-HASH-v1";
pub(crate) const PAIR_HPKE_INFO: &str = "OM-CALL-GROUP-PAIR-HPKE-INFO-v1";
pub(crate) const PAIR_EXPORT: &str = "OM-CALL-GROUP-PAIR-EXPORT-KDF-v1";
pub(crate) const CHAIN_KDF: &str = "OM-CALL-GROUP-CHAIN-KDF-v1";
pub(crate) const WRAP_KDF: &str = "OM-CALL-GROUP-WRAP-KDF-v1";
pub(crate) const SET_HASH: &str = "OM-CALL-GROUP-SET-HASH-v1";
pub(crate) const KID_MAC: &str = "OM-CALL-GROUP-KID-MAC-v1";
pub(crate) const MEDIA_BASE: &str = "OM-CALL-MEDIA-BASE-KDF-v1";
/// ADR-0300 rule 3: the sealed session description of a direct connection (CallSignal kind 9).
pub(crate) const PAIR_DESC_INFO: &str = "OM-CALL-GROUP-PAIR-DESC-HPKE-INFO-v1";
/// The largest description plaintext: the 16,400-byte `sealed_description` bound less the 16-byte tag.
pub(crate) const DESCRIPTION_MAX: usize = 16_384;

/// CallKeyEpoch limits (call.cddl): 2 to 64 members, 1 to 24 wraps per message.
pub(crate) const MEMBERS_MIN: usize = 2;
pub(crate) const MEMBERS_MAX: usize = 64;
pub(crate) const WRAPS_MAX: usize = 24;
/// A participation issues at most this many generations, so `g mod 2^16` in the key id never repeats (rule 6).
pub(crate) const GENERATIONS_MAX: u32 = 1 << 16;
/// A receiver keeps the previous generation's key this long for frames in flight (rule 5).
pub(crate) const PREVIOUS_KEY_MS: u64 = 2_000;
/// A wrap that names a join the receiver has not seen is held this long for its participant_update (rule 4, F2).
pub(crate) const HOLD_MS: u64 = 5_000;
pub(crate) const WRAPPED_LEN: usize = 48;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GroupKeyError {
    /// A join number outside 1..=255.
    JoinNumber,
    /// The pairwise HPKE step failed (bad join key or encapsulation).
    Pair(CryptoError),
    /// A chain was asked for a generation below the newest link it holds (rule 3: forward only).
    ChainBehind,
    /// The participation has issued every generation its key ids allow: leave and rejoin (rule 6).
    NeedsRejoin,
    /// A wrapped key did not open.
    WrapOpen,
    /// A CallKeyEpoch that breaks a per-kind rule (call.cddl header); the text names the rule.
    Epoch(&'static str),
    /// A session description that is empty, too long, or does not open (ADR-0300 rule 3).
    Description,
}

/// One participation of one device in one call: the device and its join number `j` (rule 1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Participation {
    pub device: [u8; 16],
    pub join: u8,
}

impl Participation {
    pub(crate) fn new(device: [u8; 16], join: u8) -> Result<Self, GroupKeyError> {
        if join == 0 {
            return Err(GroupKeyError::JoinNumber);
        }
        Ok(Self { device, join })
    }

    /// The CallMember encoding `{0: device_id, 1: join_number}`.
    fn member(&self) -> V {
        V::M(vec![
            (0, V::B(self.device.to_vec())),
            (1, V::U(u64::from(self.join))),
        ])
    }
}

/// A fresh hybrid HPKE key for one participation (rule 1). The seed never leaves the device and is wiped on drop.
pub(crate) struct JoinKey {
    seed: Zeroizing<[u8; 32]>,
    public: Vec<u8>,
}

impl JoinKey {
    pub(crate) fn generate<R: RngCore + ?Sized>(rng: &mut R) -> Self {
        let mut ikm = Zeroizing::new([0u8; 32]);
        rng.fill_bytes(&mut ikm[..]);
        Self::from_ikm(&ikm[..])
    }

    pub(crate) fn from_ikm(ikm: &[u8]) -> Self {
        let (seed, public) = hpke::derive_key_pair(ikm);
        Self {
            seed: Zeroizing::new(seed),
            public,
        }
    }

    /// The `join_key` a participant_update carries.
    pub(crate) fn public(&self) -> &[u8] {
        &self.public
    }
}

/// DS-HASH of a join key's bytes, as the pairwise HPKE info names it.
pub(crate) fn join_key_digest(public: &[u8]) -> [u8; 32] {
    ds_hash(JOIN_KEY_HASH, public)
}

/// What the pairwise HPKE info binds (rule 3).
#[derive(Clone, Copy)]
pub(crate) struct PairContext<'a> {
    pub call: &'a [u8; 16],
    pub conversation: &'a [u8],
    pub sender: Participation,
    pub recipient: Participation,
    pub recipient_key_digest: [u8; 32],
}

impl PairContext<'_> {
    pub(crate) fn info(&self) -> Vec<u8> {
        cbor::encode(&V::A(vec![
            V::T(PAIR_HPKE_INFO.into()),
            V::U(PROFILE_V1),
            V::B(self.call.to_vec()),
            V::B(self.conversation.to_vec()),
            V::B(self.sender.device.to_vec()),
            V::U(u64::from(self.sender.join)),
            V::B(self.recipient.device.to_vec()),
            V::U(u64::from(self.recipient.join)),
            digest(&self.recipient_key_digest),
        ]))
    }
}

/// One direction of one ordered pair: the newest link of its one-way chain (rule 3). Older links are wiped.
pub(crate) struct Chain {
    g: u32,
    link: Zeroizing<[u8; 32]>,
}

impl Chain {
    fn start(shared_secret: &[u8; 32], info: &[u8]) -> Self {
        let ctx = hpke::key_schedule(shared_secret, info);
        let mut link = Zeroizing::new([0u8; 32]);
        ctx.export(
            &cbor::encode(&V::A(vec![V::T(PAIR_EXPORT.into())])),
            &mut link[..],
        );
        let mut ctx = ctx;
        ctx.key.fill(0);
        ctx.exporter_secret.fill(0);
        Self { g: 0, link }
    }

    /// Sender side: encapsulate to the recipient's join key. Returns the chain and the `enc` that goes in the first
    /// wrap to this pair. `rnd` is 64 fresh random bytes (HPKE EncapsDerand).
    pub(crate) fn to_recipient(
        recipient_join_key: &[u8],
        rnd: &[u8; 64],
        ctx: &PairContext<'_>,
    ) -> Result<(Self, Vec<u8>), GroupKeyError> {
        if join_key_digest(recipient_join_key) != ctx.recipient_key_digest {
            return Err(GroupKeyError::Pair(CryptoError::InvalidPqKey));
        }
        let (ss, enc) =
            hpke::encaps_derand(recipient_join_key, rnd).map_err(GroupKeyError::Pair)?;
        let ss = Zeroizing::new(ss);
        Ok((Self::start(&ss, &ctx.info()), enc))
    }

    /// Recipient side: decapsulate the `enc` from the first wrap with this participation's join key.
    pub(crate) fn from_sender(
        own: &JoinKey,
        enc: &[u8],
        ctx: &PairContext<'_>,
    ) -> Result<Self, GroupKeyError> {
        if join_key_digest(&own.public) != ctx.recipient_key_digest {
            return Err(GroupKeyError::Pair(CryptoError::InvalidPqKey));
        }
        let ss = Zeroizing::new(hpke::decaps(&own.seed, enc).map_err(GroupKeyError::Pair)?);
        Ok(Self::start(&ss, &ctx.info()))
    }

    /// `chain_g`, derived forward from the newest link held; the older link is wiped. Asking for an older generation
    /// fails, so a compromised device cannot recover earlier keys (F5).
    pub(crate) fn link(&mut self, g: u32) -> Result<&[u8; 32], GroupKeyError> {
        if g < self.g {
            return Err(GroupKeyError::ChainBehind);
        }
        while self.g < g {
            let next = self.g + 1;
            let info = cbor::encode(&V::A(vec![V::T(CHAIN_KDF.into()), V::U(u64::from(next))]));
            let mut out = Zeroizing::new([0u8; 32]);
            hkdf_sha256(&[0u8; 32], &self.link[..], &info, &mut out[..]);
            self.link = out;
            self.g = next;
        }
        Ok(&self.link)
    }

    #[allow(dead_code)] // for the media host and diagnostics
    pub(crate) fn generation(&self) -> u32 {
        self.g
    }
}

/// What a sealed session description binds (ADR-0300 rule 3): the pair, as the pairwise HPKE info names it, and the
/// description kind in the info; the sender's seq and the Room MLS epoch in the AAD.
#[derive(Clone, Copy)]
pub(crate) struct DescriptionContext<'a> {
    pub pair: PairContext<'a>,
    /// 1 offer, 2 answer, 3 ice_update.
    pub kind: u8,
    pub seq: u32,
    pub mls_epoch: u64,
}

impl DescriptionContext<'_> {
    pub(crate) fn info(&self) -> Vec<u8> {
        let p = &self.pair;
        cbor::encode(&V::A(vec![
            V::T(PAIR_DESC_INFO.into()),
            V::U(PROFILE_V1),
            V::B(p.call.to_vec()),
            V::B(p.conversation.to_vec()),
            V::B(p.sender.device.to_vec()),
            V::U(u64::from(p.sender.join)),
            V::B(p.recipient.device.to_vec()),
            V::U(u64::from(p.recipient.join)),
            digest(&p.recipient_key_digest),
            V::U(u64::from(self.kind)),
        ]))
    }

    pub(crate) fn aad(&self) -> Vec<u8> {
        cbor::encode(&V::A(vec![
            V::T(PAIR_DESC_INFO.into()),
            V::U(u64::from(self.seq)),
            V::U(self.mls_epoch),
        ]))
    }

    fn seal_with(&self, shared_secret: &[u8; 32], description: &[u8]) -> Vec<u8> {
        let mut ctx = hpke::key_schedule(shared_secret, &self.info());
        let sealed = ctx.seal(&self.aad(), description);
        ctx.key.fill(0);
        ctx.exporter_secret.fill(0);
        sealed
    }

    fn open_with(
        &self,
        shared_secret: &[u8; 32],
        sealed: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, GroupKeyError> {
        let mut ctx = hpke::key_schedule(shared_secret, &self.info());
        let out = ctx.open(&self.aad(), sealed);
        ctx.key.fill(0);
        ctx.exporter_secret.fill(0);
        match out {
            Ok(pt) if !pt.is_empty() && pt.len() <= DESCRIPTION_MAX => Ok(Zeroizing::new(pt)),
            Ok(pt) => {
                drop(Zeroizing::new(pt));
                Err(GroupKeyError::Description)
            }
            Err(_) => Err(GroupKeyError::Description),
        }
    }

    /// Sender side: one fresh single-shot HPKE seal to the recipient's join key. Returns `(description_enc,
    /// sealed_description)`. `rnd` is 64 fresh random bytes (HPKE EncapsDerand).
    pub(crate) fn seal(
        &self,
        recipient_join_key: &[u8],
        rnd: &[u8; 64],
        description: &[u8],
    ) -> Result<(Vec<u8>, Vec<u8>), GroupKeyError> {
        if description.is_empty() || description.len() > DESCRIPTION_MAX {
            return Err(GroupKeyError::Description);
        }
        if join_key_digest(recipient_join_key) != self.pair.recipient_key_digest {
            return Err(GroupKeyError::Pair(CryptoError::InvalidPqKey));
        }
        let (ss, enc) =
            hpke::encaps_derand(recipient_join_key, rnd).map_err(GroupKeyError::Pair)?;
        let ss = Zeroizing::new(ss);
        Ok((enc, self.seal_with(&ss, description)))
    }

    /// Recipient side: open with this participation's own join key.
    pub(crate) fn open(
        &self,
        own: &JoinKey,
        enc: &[u8],
        sealed: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, GroupKeyError> {
        if join_key_digest(&own.public) != self.pair.recipient_key_digest {
            return Err(GroupKeyError::Pair(CryptoError::InvalidPqKey));
        }
        let ss = Zeroizing::new(hpke::decaps(&own.seed, enc).map_err(GroupKeyError::Pair)?);
        self.open_with(&ss, sealed)
    }
}

/// `participant_set_digest`: DS-HASH of the encoded CallKeyEpoch members set, sorted as OM-CBOR sets are.
pub(crate) fn participant_set_digest(members: &[Participation]) -> [u8; 32] {
    let mut encoded: Vec<Vec<u8>> = members.iter().map(|m| cbor::encode(&m.member())).collect();
    encoded.sort();
    encoded.dedup();
    let mut set = cbor_array_header(encoded.len());
    for e in encoded {
        set.extend_from_slice(&e);
    }
    ds_hash(SET_HASH, &set)
}

fn cbor_array_header(n: usize) -> Vec<u8> {
    // MEMBERS_MAX is 64, so the header is one or two bytes; encode it the canonical way anyway.
    let mut v = cbor::encode(&V::A(vec![V::U(0); n]));
    v.truncate(v.len() - n);
    v
}

/// The SFrame key id (rule 6): a 40-bit prefix keyed by the call id, then the join number and the generation.
pub(crate) fn kid(call: &[u8; 16], sender: Participation, g: u32) -> u64 {
    let mac = hmac_sha256(
        call,
        &cbor::encode(&V::A(vec![
            V::T(KID_MAC.into()),
            V::B(sender.device.to_vec()),
        ])),
    );
    let mut prefix = [0u8; 8];
    prefix[3..].copy_from_slice(&mac[..5]);
    (u64::from_be_bytes(prefix) << 24) | (u64::from(sender.join) << 16) | u64::from(g & 0xffff)
}

/// The SFrame base key of a sender's generation (rule 6, ADR-0218's label with the empty recipient).
pub(crate) fn media_base_key(
    call: &[u8; 16],
    sender_device: &[u8; 16],
    g: u32,
    sender_base_key: &[u8; 32],
) -> Zeroizing<[u8; 32]> {
    let info = cbor::encode(&V::A(vec![
        V::T(MEDIA_BASE.into()),
        V::B(sender_device.to_vec()),
        V::B(Vec::new()),
        V::U(u64::from(g)),
    ]));
    let mut out = Zeroizing::new([0u8; 32]);
    hkdf_sha256(call, sender_base_key, &info, &mut out[..]);
    out
}

/// What one wrap binds (rule 4).
#[derive(Clone, Copy)]
pub(crate) struct WrapContext<'a> {
    pub call: &'a [u8; 16],
    pub mls_epoch: u64,
    pub g: u32,
    pub set_digest: [u8; 32],
    pub sender: Participation,
    pub recipient: Participation,
}

impl WrapContext<'_> {
    pub(crate) fn info(&self) -> Vec<u8> {
        cbor::encode(&V::A(vec![
            V::T(WRAP_KDF.into()),
            V::U(PROFILE_V1),
            V::B(self.call.to_vec()),
            V::U(self.mls_epoch),
            V::U(u64::from(self.g)),
            digest(&self.set_digest),
            V::B(self.sender.device.to_vec()),
            V::U(u64::from(self.sender.join)),
            V::B(self.recipient.device.to_vec()),
            V::U(u64::from(self.recipient.join)),
            V::U(kid(self.call, self.sender, self.g)),
        ]))
    }

    fn cipher(&self, chain_g: &[u8; 32], salt: &[u8; 32], info: &[u8]) -> ChaCha20Poly1305 {
        let mut key = Zeroizing::new([0u8; 32]);
        hkdf_sha256(salt, chain_g, info, &mut key[..]);
        ChaCha20Poly1305::new_from_slice(&key[..]).expect("key")
    }

    /// Seal a sender base key for this recipient under `chain_g` and the generation's salt; zero nonce, the info as
    /// associated data.
    pub(crate) fn seal(
        &self,
        chain_g: &[u8; 32],
        salt: &[u8; 32],
        base: &[u8; 32],
    ) -> [u8; WRAPPED_LEN] {
        let info = self.info();
        let ct = self
            .cipher(chain_g, salt, &info)
            .encrypt(
                &[0u8; 12].into(),
                Payload {
                    msg: base,
                    aad: &info,
                },
            )
            .expect("seal");
        ct.try_into().expect("48 bytes")
    }

    pub(crate) fn open(
        &self,
        chain_g: &[u8; 32],
        salt: &[u8; 32],
        wrapped: &[u8; WRAPPED_LEN],
    ) -> Result<Zeroizing<[u8; 32]>, GroupKeyError> {
        let info = self.info();
        let pt = Zeroizing::new(
            self.cipher(chain_g, salt, &info)
                .decrypt(
                    &[0u8; 12].into(),
                    Payload {
                        msg: wrapped,
                        aad: &info,
                    },
                )
                .map_err(|_| GroupKeyError::WrapOpen)?,
        );
        let mut out = Zeroizing::new([0u8; 32]);
        out.copy_from_slice(&pt);
        Ok(out)
    }
}

/// One generation a sender has issued: its number, base key and salt (rule 4). A generation is never re-issued with
/// new material; a retransmission resends the same wraps.
pub(crate) struct SenderGeneration {
    pub g: u32,
    pub base: Zeroizing<[u8; 32]>,
    pub salt: [u8; 32],
}

/// A sender's generation counter for one participation (rule 5).
#[derive(Default)]
pub(crate) struct SenderKeys {
    current: Option<SenderGeneration>,
}

impl SenderKeys {
    /// Start the next generation with a fresh base key and salt. The old base key is wiped at once.
    pub(crate) fn next<R: RngCore + ?Sized>(
        &mut self,
        rng: &mut R,
    ) -> Result<&SenderGeneration, GroupKeyError> {
        let g = self.current.as_ref().map_or(0, |c| c.g);
        if g >= GENERATIONS_MAX {
            return Err(GroupKeyError::NeedsRejoin);
        }
        let mut base = Zeroizing::new([0u8; 32]);
        rng.fill_bytes(&mut base[..]);
        let mut salt = [0u8; 32];
        rng.fill_bytes(&mut salt);
        self.current = Some(SenderGeneration {
            g: g + 1,
            base,
            salt,
        });
        Ok(self.current.as_ref().expect("set"))
    }

    #[allow(dead_code)] // for the media host and diagnostics
    pub(crate) fn current(&self) -> Option<&SenderGeneration> {
        self.current.as_ref()
    }
}

/// What a receiver holds for one sender participation: the newest accepted generation's base key, and the previous
/// one for at most two seconds (rule 5).
#[derive(Default)]
pub(crate) struct ReceivedKeys {
    current: Option<(u32, Zeroizing<[u8; 32]>)>,
    previous: Option<(u32, Zeroizing<[u8; 32]>, u64)>,
}

impl ReceivedKeys {
    /// Accept a generation only if it is higher than the last accepted. Returns whether it was accepted.
    pub(crate) fn accept(&mut self, g: u32, base: Zeroizing<[u8; 32]>, now_ms: u64) -> bool {
        if self.current.as_ref().is_some_and(|(last, _)| g <= *last) {
            return false;
        }
        self.previous = self
            .current
            .take()
            .map(|(pg, key)| (pg, key, now_ms.saturating_add(PREVIOUS_KEY_MS)));
        self.current = Some((g, base));
        true
    }

    /// The base key for frames of generation `g`, if still held.
    #[allow(dead_code)] // for the media host and diagnostics
    pub(crate) fn key(&mut self, g: u32, now_ms: u64) -> Option<&[u8; 32]> {
        self.sweep(now_ms);
        match (&self.current, &self.previous) {
            (Some((cg, key)), _) if *cg == g => Some(key),
            (_, Some((pg, key, _))) if *pg == g => Some(key),
            _ => None,
        }
    }

    pub(crate) fn sweep(&mut self, now_ms: u64) {
        if self
            .previous
            .as_ref()
            .is_some_and(|(_, _, until)| now_ms >= *until)
        {
            self.previous = None;
        }
    }

    pub(crate) fn last_accepted(&self) -> Option<u32> {
        self.current.as_ref().map(|(g, _)| *g)
    }
}

/// A wrap as the per-kind rules see it.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WrapView {
    pub recipient: Participation,
    #[allow(dead_code)] // for the media host and diagnostics
    pub has_enc: bool,
}

/// The call.cddl per-kind rules for one `key_epoch` from `sender`, before any wrap is opened.
pub(crate) fn check_key_epoch(
    sender: Participation,
    members: &[Participation],
    wraps: &[WrapView],
) -> Result<(), GroupKeyError> {
    use GroupKeyError::Epoch;
    if !(MEMBERS_MIN..=MEMBERS_MAX).contains(&members.len()) {
        return Err(Epoch("members count"));
    }
    if wraps.is_empty() || wraps.len() > WRAPS_MAX {
        return Err(Epoch("wraps count"));
    }
    let set: BTreeSet<_> = members.iter().copied().collect();
    if set.len() != members.len() {
        return Err(Epoch("duplicate member"));
    }
    if set.iter().map(|m| m.device).collect::<BTreeSet<_>>().len() != set.len() {
        return Err(Epoch("one device listed with two join numbers"));
    }
    if !set.contains(&sender) {
        return Err(Epoch("sender not in members"));
    }
    let mut seen = BTreeSet::new();
    for w in wraps {
        if w.recipient.device == sender.device {
            return Err(Epoch("wrap to sender"));
        }
        if !set.contains(&w.recipient) {
            return Err(Epoch("wrap recipient not in members"));
        }
        if !seen.insert(w.recipient.device) {
            return Err(Epoch("two wraps to one recipient"));
        }
    }
    Ok(())
}

/// What a receiver does with a `key_epoch` whose members it compares with what it has seen (rule 4, F2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Admit {
    Accept,
    /// A listed join has not arrived yet: hold for up to `HOLD_MS`, then drop.
    Hold,
    Drop,
}

/// `joined`: participations whose `participant_update` (joined) the receiver has; `gone`: participations it has seen
/// leave or lose membership after joining.
pub(crate) fn admit(
    own: Participation,
    members: &[Participation],
    joined: &BTreeSet<Participation>,
    gone: &BTreeSet<Participation>,
) -> Admit {
    if !members.contains(&own) || members.iter().any(|m| gone.contains(m)) {
        return Admit::Drop;
    }
    if members.iter().all(|m| *m == own || joined.contains(m)) {
        Admit::Accept
    } else {
        Admit::Hold
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::hex;

    fn dev(c: u8) -> [u8; 16] {
        [c; 16]
    }

    fn p(c: u8, j: u8) -> Participation {
        Participation::new(dev(c), j).unwrap()
    }

    struct Fixture {
        call: [u8; 16],
        conv: Vec<u8>,
        a: Participation,
        b: Participation,
        bkey: JoinKey,
    }

    fn fixture() -> Fixture {
        Fixture {
            call: [7; 16],
            conv: vec![9; 32],
            a: p(0xa1, 1),
            b: p(0xb2, 3),
            bkey: JoinKey::from_ikm(b"join-key-ikm-b"),
        }
    }

    fn pair<'a>(f: &'a Fixture, digest: [u8; 32]) -> PairContext<'a> {
        PairContext {
            call: &f.call,
            conversation: &f.conv,
            sender: f.a,
            recipient: f.b,
            recipient_key_digest: digest,
        }
    }

    #[test]
    fn both_ends_of_a_pair_reach_the_same_links_and_the_wrap_opens() {
        let f = fixture();
        let d = join_key_digest(f.bkey.public());
        let (mut sa, enc) = Chain::to_recipient(f.bkey.public(), &[5; 64], &pair(&f, d)).unwrap();
        let mut sb = Chain::from_sender(&f.bkey, &enc, &pair(&f, d)).unwrap();
        assert_eq!(enc.len(), hpke::NENC);
        assert_eq!(sa.link(3).unwrap(), sb.link(3).unwrap());
        let members = [f.a, f.b];
        let w = WrapContext {
            call: &f.call,
            mls_epoch: 7,
            g: 3,
            set_digest: participant_set_digest(&members),
            sender: f.a,
            recipient: f.b,
        };
        let base = [0x42; 32];
        let wrapped = w.seal(sa.link(3).unwrap(), &[1; 32], &base);
        assert_eq!(
            *w.open(sb.link(3).unwrap(), &[1; 32], &wrapped).unwrap(),
            base
        );
        // Every bound value matters: epoch, salt, recipient's join number.
        let other_epoch = WrapContext { mls_epoch: 8, ..w };
        assert_eq!(
            other_epoch
                .open(sb.link(3).unwrap(), &[1; 32], &wrapped)
                .err(),
            Some(GroupKeyError::WrapOpen)
        );
        assert_eq!(
            w.open(sb.link(3).unwrap(), &[2; 32], &wrapped).err(),
            Some(GroupKeyError::WrapOpen)
        );
        let rejoined = WrapContext {
            recipient: p(0xb2, 4),
            ..w
        };
        assert_eq!(
            rejoined.open(sb.link(3).unwrap(), &[1; 32], &wrapped).err(),
            Some(GroupKeyError::WrapOpen)
        );
    }

    #[test]
    fn a_chain_only_moves_forward() {
        let f = fixture();
        let d = join_key_digest(f.bkey.public());
        let (mut c, _) = Chain::to_recipient(f.bkey.public(), &[5; 64], &pair(&f, d)).unwrap();
        let l5 = *c.link(5).unwrap();
        assert_eq!(c.generation(), 5);
        assert_eq!(*c.link(5).unwrap(), l5);
        assert_eq!(c.link(4).err(), Some(GroupKeyError::ChainBehind));
        assert_ne!(*c.link(6).unwrap(), l5);
    }

    #[test]
    fn a_pair_refuses_a_join_key_that_does_not_match_its_digest() {
        let f = fixture();
        let wrong = join_key_digest(b"another key");
        assert!(matches!(
            Chain::to_recipient(f.bkey.public(), &[5; 64], &pair(&f, wrong)),
            Err(GroupKeyError::Pair(_))
        ));
        let d = join_key_digest(f.bkey.public());
        let (_, enc) = Chain::to_recipient(f.bkey.public(), &[5; 64], &pair(&f, d)).unwrap();
        let other = JoinKey::from_ikm(b"other");
        assert!(Chain::from_sender(&other, &enc, &pair(&f, d)).is_err());
    }

    #[test]
    fn a_crashed_sender_that_reuses_a_generation_still_gets_a_new_wrap_key() {
        // F4: the same chain link and generation with a new salt give unrelated ciphertexts for the same base key.
        let link = [3u8; 32];
        let members = [p(1, 1), p(2, 1)];
        let w = WrapContext {
            call: &[0; 16],
            mls_epoch: 1,
            g: 1,
            set_digest: participant_set_digest(&members),
            sender: members[0],
            recipient: members[1],
        };
        let a = w.seal(&link, &[1; 32], &[9; 32]);
        let b = w.seal(&link, &[2; 32], &[9; 32]);
        assert_ne!(a[..32], b[..32]);
    }

    #[test]
    fn the_set_digest_ignores_order_and_the_kid_carries_join_and_generation() {
        let (a, b, c) = (p(1, 1), p(2, 1), p(3, 2));
        assert_eq!(
            participant_set_digest(&[a, b, c]),
            participant_set_digest(&[c, a, b])
        );
        assert_ne!(
            participant_set_digest(&[a, b]),
            participant_set_digest(&[a, p(2, 2)])
        );
        let call = [4u8; 16];
        let k = kid(&call, c, 0x1_0005);
        assert_eq!(k & 0xffff, 5);
        assert_eq!((k >> 16) & 0xff, 2);
        assert_eq!(
            k >> 24,
            kid(&call, p(3, 9), 1) >> 24,
            "the prefix depends on the device only"
        );
        assert_ne!(k >> 24, kid(&[5; 16], c, 5) >> 24, "and on the call");
    }

    #[test]
    fn a_sender_issues_increasing_generations_with_fresh_material_until_it_must_rejoin() {
        let mut rng = rand_core::UnwrapErr(rand_core::OsRng);
        let mut s = SenderKeys::default();
        let (g1, b1, s1) = {
            let x = s.next(&mut rng).unwrap();
            (x.g, *x.base, x.salt)
        };
        let x = s.next(&mut rng).unwrap();
        assert_eq!((g1, x.g), (1, 2));
        assert_ne!(*x.base, b1);
        assert_ne!(x.salt, s1);
        s.current.as_mut().unwrap().g = GENERATIONS_MAX;
        assert_eq!(s.next(&mut rng).err(), Some(GroupKeyError::NeedsRejoin));
    }

    #[test]
    fn a_receiver_takes_only_higher_generations_and_keeps_the_previous_for_two_seconds() {
        let mut r = ReceivedKeys::default();
        assert!(r.accept(2, Zeroizing::new([2; 32]), 1_000));
        assert!(
            !r.accept(2, Zeroizing::new([9; 32]), 1_100),
            "equal generation"
        );
        assert!(
            !r.accept(1, Zeroizing::new([9; 32]), 1_100),
            "older generation"
        );
        assert_eq!(r.key(2, 1_100), Some(&[2; 32]));
        assert!(r.accept(5, Zeroizing::new([5; 32]), 2_000));
        assert_eq!(r.key(2, 3_999), Some(&[2; 32]));
        assert_eq!(r.key(2, 4_000), None);
        assert_eq!(r.key(5, 4_000), Some(&[5; 32]));
        assert_eq!(r.last_accepted(), Some(5));
    }

    #[test]
    fn key_epoch_rules() {
        let (a, b, c) = (p(1, 1), p(2, 1), p(3, 2));
        let w = |x: Participation| WrapView {
            recipient: x,
            has_enc: false,
        };
        assert_eq!(check_key_epoch(a, &[a, b, c], &[w(b), w(c)]), Ok(()));
        let e = |r| Err(GroupKeyError::Epoch(r));
        assert_eq!(check_key_epoch(a, &[a], &[w(b)]), e("members count"));
        assert_eq!(check_key_epoch(a, &[a, b], &[]), e("wraps count"));
        assert_eq!(
            check_key_epoch(a, &[b, c], &[w(b)]),
            e("sender not in members")
        );
        assert_eq!(check_key_epoch(a, &[a, b], &[w(a)]), e("wrap to sender"));
        assert_eq!(
            check_key_epoch(a, &[a, b], &[w(c)]),
            e("wrap recipient not in members")
        );
        assert_eq!(
            check_key_epoch(a, &[a, b, c], &[w(p(3, 1))]),
            e("wrap recipient not in members")
        );
        assert_eq!(
            check_key_epoch(a, &[a, b], &[w(b), w(b)]),
            e("two wraps to one recipient")
        );
        assert_eq!(
            check_key_epoch(a, &[a, b, p(2, 2)], &[w(b)]),
            e("one device listed with two join numbers")
        );
        let many: Vec<_> = (0..25u8).map(|i| p(100 + i, 1)).collect();
        let mut members = vec![a];
        members.extend(&many);
        let wraps: Vec<_> = many.iter().map(|x| w(*x)).collect();
        assert_eq!(check_key_epoch(a, &members, &wraps), e("wraps count"));
        assert_eq!(
            Participation::new(dev(1), 0).err(),
            Some(GroupKeyError::JoinNumber)
        );
    }

    #[test]
    fn a_receiver_holds_for_an_unseen_join_and_drops_a_departed_one() {
        let (me, a, b) = (p(9, 1), p(1, 1), p(2, 1));
        let joined: BTreeSet<_> = [a].into();
        let none = BTreeSet::new();
        assert_eq!(admit(me, &[me, a], &joined, &none), Admit::Accept);
        assert_eq!(admit(me, &[me, a, b], &joined, &none), Admit::Hold);
        assert_eq!(admit(me, &[a, b], &joined, &none), Admit::Drop);
        let gone: BTreeSet<_> = [b].into();
        assert_eq!(admit(me, &[me, a, b], &joined, &gone), Admit::Drop);
    }

    #[test]
    fn media_base_key_differs_by_generation_and_sender() {
        let call = [1u8; 16];
        let k1 = media_base_key(&call, &dev(1), 1, &[2; 32]);
        assert_ne!(*k1, *media_base_key(&call, &dev(1), 2, &[2; 32]));
        assert_ne!(*k1, *media_base_key(&call, &dev(3), 1, &[2; 32]));
        assert_eq!(hex(&k1[..]).len(), 64);
    }

    #[test]
    fn a_sealed_description_opens_only_for_its_recipient_kind_seq_and_epoch() {
        let f = fixture();
        let d = join_key_digest(f.bkey.public());
        let carol = JoinKey::from_ikm(b"carol");
        let dc = DescriptionContext {
            pair: pair(&f, d),
            kind: 1,
            seq: 3,
            mls_epoch: 7,
        };
        let sdp = b"v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\n";
        let (enc, sealed) = dc.seal(f.bkey.public(), &[3; 64], sdp).unwrap();
        assert_eq!(enc.len(), hpke::NENC);
        assert_eq!(sealed.len(), sdp.len() + 16);
        assert_eq!(&dc.open(&f.bkey, &enc, &sealed).unwrap()[..], &sdp[..]);
        for other in [
            DescriptionContext { kind: 2, ..dc },
            DescriptionContext { seq: 4, ..dc },
            DescriptionContext { mls_epoch: 8, ..dc },
        ] {
            assert_eq!(
                other.open(&f.bkey, &enc, &sealed),
                Err(GroupKeyError::Description)
            );
        }
        // Someone else's join key: the digest check refuses it before any decapsulation.
        assert!(dc.open(&carol, &enc, &sealed).is_err());
        assert_eq!(
            dc.seal(f.bkey.public(), &[3; 64], b""),
            Err(GroupKeyError::Description)
        );
        assert_eq!(
            dc.seal(f.bkey.public(), &[3; 64], &vec![0; DESCRIPTION_MAX + 1]),
            Err(GroupKeyError::Description)
        );
    }

    /// Agreement with the independent Python implementation (verification/prototypes/call-wire/group_keys_kat.py).
    #[test]
    fn known_answers_match_the_independent_implementation() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../verification/vectors/call-group-keys-kat.json"
        );
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let b = |v: &serde_json::Value| crate::crypto::unhex(v.as_str().unwrap()).unwrap();
        let a16 = |v: &serde_json::Value| -> [u8; 16] { b(v).try_into().unwrap() };
        let a32 = |v: &serde_json::Value| -> [u8; 32] { b(v).try_into().unwrap() };
        let part = |v: &serde_json::Value| {
            Participation::new(a16(&v[0]), v[1].as_u64().unwrap() as u8).unwrap()
        };
        let cases = doc["cases"].as_array().unwrap();
        assert!(cases.len() >= 2);
        for c in cases {
            let (i, o) = (&c["in"], &c["out"]);
            let call = a16(&i["call"]);
            let conv = b(&i["conversation"]);
            let (s, r) = (part(&i["sender"]), part(&i["recipient"]));
            let rk = b(&i["recipient_join_key"]);
            let d = join_key_digest(&rk);
            assert_eq!(hex(&d), o["join_key_digest"].as_str().unwrap());
            let pc = PairContext {
                call: &call,
                conversation: &conv,
                sender: s,
                recipient: r,
                recipient_key_digest: d,
            };
            assert_eq!(hex(&pc.info()), o["pair_info"].as_str().unwrap());
            let mut chain = Chain::start(&a32(&i["hpke_shared_secret"]), &pc.info());
            assert_eq!(hex(&chain.link[..]), o["chain_0"].as_str().unwrap());
            let g = i["generation"].as_u64().unwrap() as u32;
            let link = *chain.link(g).unwrap();
            assert_eq!(hex(&link), o["chain_g"].as_str().unwrap());
            let mut members = vec![s, r];
            members.extend(i["other_members"].as_array().unwrap().iter().map(part));
            let sd = participant_set_digest(&members);
            assert_eq!(hex(&sd), o["participant_set_digest"].as_str().unwrap());
            assert_eq!(kid(&call, s, g), o["kid"].as_u64().unwrap());
            let w = WrapContext {
                call: &call,
                mls_epoch: i["mls_epoch"].as_u64().unwrap(),
                g,
                set_digest: sd,
                sender: s,
                recipient: r,
            };
            assert_eq!(hex(&w.info()), o["wrap_info"].as_str().unwrap());
            let base = a32(&i["sender_base_key"]);
            let salt = a32(&i["epoch_salt"]);
            let wrapped = w.seal(&link, &salt, &base);
            assert_eq!(hex(&wrapped), o["wrapped_key"].as_str().unwrap());
            assert_eq!(*w.open(&link, &salt, &wrapped).unwrap(), base);
            assert_eq!(
                hex(&media_base_key(&call, &s.device, g, &base)[..]),
                o["media_base_key"].as_str().unwrap()
            );
            let pd = &c["pair_description"];
            let dc = DescriptionContext {
                pair: pc,
                kind: pd["kind"].as_u64().unwrap() as u8,
                seq: pd["seq"].as_u64().unwrap() as u32,
                mls_epoch: i["mls_epoch"].as_u64().unwrap(),
            };
            assert_eq!(hex(&dc.info()), pd["info"].as_str().unwrap());
            assert_eq!(hex(&dc.aad()), pd["aad"].as_str().unwrap());
            let ss = a32(&i["hpke_shared_secret"]);
            let sealed = dc.seal_with(&ss, &b(&pd["description"]));
            assert_eq!(hex(&sealed), pd["sealed"].as_str().unwrap());
            assert_eq!(
                dc.open_with(&ss, &sealed).unwrap()[..],
                b(&pd["description"])[..]
            );
        }
    }
}
