// SPDX-License-Identifier: MPL-2.0
//! A bot's card and the `om:bot/` link to it (ADR-0446, `spec/cddl/service-card.cddl`). The bot signs a card with its
//! endpoint key: its service and endpoint IDs, its name, a single-use KeyPackage and a route. The card is too large to
//! paste, so it is sealed once and kept in the bot's BlobStore, and the link names it. Whoever holds the link can read
//! the card; the bot's owner gives the link to the person who adds it.

use super::link::clean_name;
use super::{GroupError, R, err};
use crate::crypto::PROFILE_V1;
use crate::crypto::cbor::{self, V};
use crate::crypto::rng::{CryptoRng, RngCore};
use crate::crypto::sig::{self, DeviceSigner, ROLE_DEVICE, ds_hash};
use crate::flows::{b64url, unb64url};
use om_codec::Registry;

pub const TYPE: u64 = 76;
pub const LBL_SIG: &str = "OM-SERVICE-CARD-SIG-v1";
pub const LBL_HASH: &str = "OM-SERVICE-CARD-HASH-v1";
pub const PREFIX: &str = "om:bot/";
/// The largest signed card a link may name.
pub const MAX_CARD: usize = 65_536;
/// The longest link text a device reads.
pub const MAX_LINK_CHARS: usize = 4_096;
/// How long a card, and the blob a link names, lasts.
pub const LIFETIME_S: u64 = 7 * 86_400;
/// A card claiming to last longer than this is refused.
const MAX_AHEAD_S: u64 = 15 * 86_400;

/// A bot's name as shown: what [`clean_name`] keeps of it, and only when it keeps all of it.
pub fn shown_name(name: &str) -> Option<String> {
    clean_name(name).filter(|n| n == name && !n.is_empty())
}

#[derive(Clone, PartialEq, Eq)]
pub struct Card {
    pub service_id: [u8; 32],
    pub endpoint_id: [u8; 16],
    pub endpoint_key: Vec<u8>,
    pub name: String,
    pub key_package: Vec<u8>,
    pub route: Vec<u8>,
    pub not_after: u64,
}

impl core::fmt::Debug for Card {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Card").finish_non_exhaustive()
    }
}

impl Card {
    fn body(&self) -> Vec<u8> {
        cbor::encode(&V::M(vec![
            (0, V::U(TYPE)),
            (1, V::U(1)),
            (2, V::B(self.service_id.to_vec())),
            (3, V::B(self.endpoint_id.to_vec())),
            (4, V::B(self.endpoint_key.clone())),
            (5, V::T(self.name.clone())),
            (6, V::B(self.key_package.clone())),
            (7, V::B(self.route.clone())),
            (8, V::U(self.not_after)),
        ]))
    }

    /// The hash of the body: what the person who adds the bot approved.
    pub fn hash(&self) -> [u8; 32] {
        ds_hash(LBL_HASH, &self.body())
    }

    /// The signed envelope, by the endpoint key the card names.
    pub fn sign(&self, signer: &DeviceSigner, rnd: [u8; 32]) -> Vec<u8> {
        let body = self.body();
        let s = signer.sign_with(
            &sig::ds_sig(LBL_SIG, PROFILE_V1, ROLE_DEVICE, &self.endpoint_id, &body),
            rnd,
        );
        sig::envelope(
            body,
            vec![sig::signature_entry(
                &self.endpoint_id,
                PROFILE_V1,
                ROLE_DEVICE,
                s,
            )],
        )
    }

    /// Open a signed card: registry shape, a name that shows as written, and the signature of the key it names. An
    /// expired card, or one claiming to last too long, is refused.
    pub fn open(signed: &[u8], now_s: u64) -> R<Card> {
        let bad = || GroupError("bot_link_invalid");
        if signed.len() > MAX_CARD {
            return Err(bad());
        }
        let v = cbor::decode(signed).map_err(|_| bad())?;
        let body = v.get(1).and_then(|b| b.b()).map_err(|_| bad())?.to_vec();
        Registry::w4()
            .check_body("ServiceCard", &body)
            .map_err(|_| bad())?;
        let b = cbor::decode(&body).map_err(|_| bad())?;
        let bytes = |k| {
            b.get(k)
                .and_then(|x| x.b())
                .map(<[u8]>::to_vec)
                .map_err(|_| bad())
        };
        let card = Card {
            service_id: bytes(2)?.try_into().map_err(|_| bad())?,
            // the group's endpoint directory keys leaves by 16 bytes (ADR-0445)
            endpoint_id: bytes(3)?.try_into().map_err(|_| bad())?,
            endpoint_key: bytes(4)?,
            name: b
                .get(5)
                .and_then(|x| x.t())
                .ok()
                .and_then(shown_name)
                .ok_or_else(bad)?,
            key_package: bytes(6)?,
            route: bytes(7)?,
            not_after: b.get(8).and_then(|x| x.u()).map_err(|_| bad())?,
        };
        sig::open_envelope(
            signed,
            LBL_SIG,
            PROFILE_V1,
            ROLE_DEVICE,
            &card.endpoint_id,
            &card.endpoint_key,
        )
        .map_err(|_| bad())?;
        if card.not_after <= now_s {
            return err("bot_link_expired");
        }
        if card.not_after > now_s.saturating_add(MAX_AHEAD_S) {
            return Err(bad());
        }
        Ok(card)
    }
}

/// The bot's first `ServiceControlState` (ADR-0446): controlled by the person who adds it, listing the one endpoint the
/// card names, mode `remote_om`. Built from the card alone, so adding the same card again gives the same head.
pub fn control_head(card: &Card, account: &[u8]) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(48)),
        (1, V::U(1)),
        (2, V::B(card.service_id.to_vec())),
        (3, V::U(1)),
        (5, V::A(vec![principal(account)])),
        (6, V::U(1)),
        (
            7,
            V::A(vec![V::M(vec![
                (0, V::B(card.endpoint_id.to_vec())),
                (1, V::U(1)),
                (2, V::U(PROFILE_V1)),
                (3, V::B(card.endpoint_key.clone())),
                (4, V::U(2)),
            ])]),
        ),
        (8, V::M(vec![(0, V::T(card.name.clone()))])),
    ]))
}

/// The head after `prev` that withdraws every endpoint key it lists (ADR-0447): the next version, naming `prev` by
/// its hash, with all else as it was.
pub fn withdrawal_head(prev: &[u8], prev_hash: &[u8; 32]) -> R<Vec<u8>> {
    let bad = || GroupError("malformed");
    let V::M(mut head) = cbor::decode(prev).map_err(|_| bad())? else {
        return Err(bad());
    };
    let mut version = None;
    head.retain(|(k, v)| {
        if *k == 3 {
            version = v.u().ok();
        }
        !matches!(k, 3 | 4)
    });
    head.push((
        3,
        V::U(version.and_then(|v| v.checked_add(1)).ok_or_else(bad)?),
    ));
    head.push((4, sig::digest(prev_hash)));
    let (_, V::A(endpoints)) = head.iter_mut().find(|(k, _)| *k == 7).ok_or_else(bad)? else {
        return Err(bad());
    };
    for e in endpoints {
        let V::M(fields) = e else {
            return Err(bad());
        };
        for (k, v) in fields {
            if *k == 1 {
                *v = V::U(crate::service_control::REVOKED);
            }
        }
    }
    head.sort_by_key(|(k, _)| *k);
    Ok(cbor::encode(&V::M(head)))
}

/// The installation that lets the bot post in one group: a full member with `message.send`, created and approved by the
/// person who added it, under the head of `head_hash`. `approved` is the card's hash.
pub fn installation(
    conv: &[u8],
    service: &[u8; 32],
    account: &[u8],
    incarnation: &[u8; 16],
    head_hash: &[u8; 32],
    approved: &[u8; 32],
) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(50)),
        (1, V::U(1)),
        (2, V::B(incarnation.to_vec())),
        (3, V::B(service.to_vec())),
        (4, V::M(vec![(0, V::U(2)), (1, V::B(conv.to_vec()))])),
        (5, V::A(vec![V::T("message.send".into())])),
        (6, V::U(3)),
        (7, V::A(vec![])),
        (
            9,
            V::M(vec![(0, principal(account)), (1, sig::digest(approved))]),
        ),
        (10, principal(account)),
        (11, V::U(1)),
        (13, V::M(vec![(0, V::U(1)), (1, sig::digest(head_hash))])),
        (14, V::U(1)),
    ]))
}

fn principal(account: &[u8]) -> V {
    V::M(vec![(0, V::U(1)), (1, V::B(account.to_vec()))])
}

/// A signed card sealed once for the BlobStore: the host uploads `ciphertext` under `blob_id`.
pub struct SealedCard {
    pub blob_id: [u8; 32],
    pub key: [u8; 32],
    pub digest: [u8; 32],
    pub size: u64,
    pub ciphertext: Vec<u8>,
}

pub fn seal<Rg: RngCore + CryptoRng>(signed: &[u8], rng: &mut Rg) -> SealedCard {
    let (mut blob_id, mut key) = ([0u8; 32], [0u8; 32]);
    rng.fill_bytes(&mut blob_id);
    rng.fill_bytes(&mut key);
    let ciphertext = crate::attach::seal(&key, &blob_id, signed);
    SealedCard {
        blob_id,
        key,
        digest: crate::attach::ciphertext_digest(&ciphertext),
        size: signed.len() as u64,
        ciphertext,
    }
}

/// `bot-link`: where a card is, and the key that opens it.
#[derive(Clone, PartialEq, Eq)]
pub struct BotLink {
    pub blob_id: [u8; 32],
    pub key: [u8; 32],
    pub digest: [u8; 32],
    pub size: u64,
    pub read_cap: Vec<u8>,
    pub locations: Vec<String>,
}

impl core::fmt::Debug for BotLink {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("BotLink").finish_non_exhaustive()
    }
}

impl BotLink {
    fn valid(&self) -> bool {
        (1..=MAX_CARD as u64).contains(&self.size)
            && (16..=64).contains(&self.read_cap.len())
            && (1..=8).contains(&self.locations.len())
            && self
                .locations
                .iter()
                .all(|l| !l.is_empty() && l.len() <= 2048)
    }

    pub fn encode(&self) -> R<String> {
        if !self.valid() {
            return err("bot_link_invalid");
        }
        let v = V::A(vec![
            V::U(1),
            V::B(self.blob_id.to_vec()),
            V::B(self.key.to_vec()),
            V::B(self.digest.to_vec()),
            V::U(self.size),
            V::B(self.read_cap.clone()),
            V::A(self.locations.iter().map(|l| V::T(l.clone())).collect()),
        ]);
        let text = format!("{PREFIX}{}", b64url(&cbor::encode(&v)));
        if text.len() > MAX_LINK_CHARS {
            return err("bot_link_invalid");
        }
        Ok(text)
    }

    /// Strict: the prefix, unpadded base64url of the canonical array, nothing else.
    pub fn parse(text: &str) -> R<BotLink> {
        let bad = || GroupError("bot_link_invalid");
        let t = text.trim();
        if t.len() > MAX_LINK_CHARS {
            return Err(bad());
        }
        let raw = t.strip_prefix(PREFIX).and_then(unb64url).ok_or_else(bad)?;
        let v = cbor::decode(&raw).map_err(|_| bad())?;
        let a = v.a().map_err(|_| bad())?;
        if a.len() != 7 || a[0].u().ok() != Some(1) {
            return Err(bad());
        }
        let b32 =
            |v: &V| -> R<[u8; 32]> { v.b().ok().and_then(|x| x.try_into().ok()).ok_or_else(bad) };
        let link = BotLink {
            blob_id: b32(&a[1])?,
            key: b32(&a[2])?,
            digest: b32(&a[3])?,
            size: a[4].u().map_err(|_| bad())?,
            read_cap: a[5].b().map_err(|_| bad())?.to_vec(),
            locations: a[6]
                .a()
                .map_err(|_| bad())?
                .iter()
                .map(|x| x.t().map(str::to_string).map_err(|_| bad()))
                .collect::<R<_>>()?,
        };
        if !link.valid() || cbor::encode(&v) != raw {
            return Err(bad());
        }
        Ok(link)
    }

    /// The sealed length the BlobStore holds.
    pub fn sealed_len(&self) -> u64 {
        self.size + crate::attach::TAG_LEN
    }

    /// Check the fetched bytes, open them and check the card inside.
    pub fn open(&self, ciphertext: &[u8], now_s: u64) -> R<Card> {
        let a = crate::attach::AttachmentRef {
            blob_id: self.blob_id,
            media_type: String::new(),
            plaintext_size: self.size,
            ciphertext_digest: self.digest,
            key: self.key,
            locations: vec![],
            filename: None,
            width: None,
            height: None,
            duration_ms: None,
            read_cap: None,
        };
        let signed = a
            .open(ciphertext)
            .map_err(|_| GroupError("bot_link_invalid"))?;
        Card::open(&signed, now_s)
    }
}
