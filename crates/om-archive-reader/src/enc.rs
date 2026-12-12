// SPDX-License-Identifier: MPL-2.0
//! The encrypted profile `OMA-ENC-1` (ADR-0310; OM_ARCHIVE_V1_SPEC.md section 6). Only reviewed constructions:
//! HKDF-SHA256, HMAC-SHA256, ChaCha20-Poly1305 and the STREAM chunking profiled by the age format. Every key is a
//! 256-bit symmetric key, so a quantum computer gains only Grover's square-root speed-up against it.
//!
//! The passphrase never reaches this crate. A passphrase recipient publishes its Argon2id salt and cost in the header
//! ([`inspect_protection`]); the host normalizes the passphrase, derives the 32-byte key with exactly those settings and
//! hands over only that key ([`ArchiveKey::PassphraseKek`]), the same split the app's backup file uses.

use crate::cbor::{self, Node};
use crate::manifest::{exact, fixed, req, text, unsigned};
use crate::{ArchiveError, Limits, zip};
use chacha20poly1305::ChaCha20Poly1305;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

/// The profile identifier carried in the header and the manifest.
pub const PROFILE: &str = "OMA-ENC-1";
pub const CHUNK_SIZE: usize = 65536;
const TAG: usize = 16;
pub(crate) const HEADER_ENTRY: &str = "om-archive-v1/header.cbor";
const MAX_RECIPIENTS: usize = 16;
const WRAPPED_LEN: usize = 48;

/// Argon2id settings of one passphrase recipient.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Argon2Params {
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

/// The cost every OM writer uses: 64 MiB and 3 passes, the floor of section 6.2 and the cost of the app's own lock.
pub const DEFAULT_PARAMS: Argon2Params = Argon2Params {
    m_kib: 65_536,
    t: 3,
    p: 1,
};

/// What a reader agrees to spend before it runs any KDF. The format's ceiling is 4 GiB; a phone or a browser tab cannot
/// give that, so the default stops at the backup file's 256 MiB and four lanes (ADR-0310 rule 5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfPolicy {
    pub max_m_kib: u32,
    pub max_p: u32,
    /// Passphrase recipients the reader is willing to try (each costs one Argon2id run per offered key).
    pub max_passphrase_recipients: usize,
    /// Accept the committed test vectors' token cost (m_kib 8, t 1). Never set outside tests and test builds.
    pub insecure_test_kdf: bool,
}

impl Default for KdfPolicy {
    fn default() -> Self {
        Self {
            max_m_kib: 262_144,
            max_p: 4,
            max_passphrase_recipients: 4,
            insecure_test_kdf: false,
        }
    }
}

impl KdfPolicy {
    /// The format floor and ceiling, then this reader's own ceiling. Checked before any KDF runs.
    pub fn accepts(&self, a: Argon2Params) -> bool {
        let format_ceiling = a.m_kib <= 4 * 1024 * 1024 && a.t <= 10 && (1..=8).contains(&a.p);
        let floor = if self.insecure_test_kdf {
            a.m_kib >= 8 && a.t >= 1
        } else {
            a.m_kib >= 65_536 && a.t >= 3
        };
        format_ceiling
            && floor
            && a.m_kib >= 8 * a.p
            && a.m_kib <= self.max_m_kib
            && a.p <= self.max_p
    }
}

/// A key the caller offers for opening an archive. Zeroed when dropped.
#[derive(Clone)]
pub enum ArchiveKey {
    /// The 32-byte Argon2id output for one passphrase recipient, derived by the host with that recipient's salt and cost.
    PassphraseKek {
        salt: [u8; 16],
        params: Argon2Params,
        kek: [u8; 32],
    },
    /// A high-entropy 32-byte key, such as a recovery code.
    RawKey([u8; 32]),
}

impl Drop for ArchiveKey {
    fn drop(&mut self) {
        match self {
            Self::PassphraseKek { kek, .. } => kek.zeroize(),
            Self::RawKey(k) => k.zeroize(),
        }
    }
}

/// One recipient as the header states it: what the host needs to derive a key, never a secret.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RecipientInfo {
    Passphrase {
        salt: [u8; 16],
        params: Argon2Params,
    },
    RawKey {
        key_id: [u8; 8],
    },
    /// A recipient type this reader does not know. It is skipped; the header MAC still binds it.
    Unknown,
}

/// The public part of an encrypted archive's header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Protection {
    pub archive_id: [u8; 16],
    pub recipients: Vec<RecipientInfo>,
}

pub(crate) struct Header<'a> {
    pub(crate) protection: Protection,
    wrapped: Vec<Option<&'a [u8]>>,
    mac: [u8; 32],
    /// The canonical header without `header_mac`, rebuilt from the exact encoded pairs.
    core: Vec<u8>,
}

/// Archive key, zeroed when dropped.
pub(crate) struct OpenKey(pub(crate) [u8; 32]);
impl Drop for OpenKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

// ---- primitives ----

pub(crate) fn hkdf(ikm: &[u8], salt: &[u8], info: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    Hkdf::<Sha256>::new(Some(salt), ikm)
        .expand(info, &mut out)
        .expect("32 bytes is a valid HKDF length");
    out
}

pub(crate) fn hmac(key: &[u8; 32], msg: &[u8]) -> [u8; 32] {
    let mut m = <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("fixed HMAC key length");
    m.update(msg);
    let mut out = [0u8; 32];
    out.copy_from_slice(&m.finalize().into_bytes());
    out
}

fn hmac_verify(key: &[u8; 32], msg: &[u8], tag: &[u8]) -> bool {
    let mut m = <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("fixed HMAC key length");
    m.update(msg);
    m.verify_slice(tag).is_ok()
}

fn aead(key: &[u8; 32]) -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(key.into())
}

pub(crate) fn wrap_aad(archive_id: &[u8; 16]) -> Vec<u8> {
    [b"OM-ARCHIVE-v1 wrap\0".as_slice(), archive_id].concat()
}

/// Every KEK is single-use (a fresh salt or this archive's ID) and wraps exactly one key, so the zero nonce is safe.
pub(crate) fn wrap(kek: &[u8; 32], archive_id: &[u8; 16], key: &[u8; 32]) -> Vec<u8> {
    aead(kek)
        .encrypt(
            (&[0u8; 12]).into(),
            Payload {
                msg: key,
                aad: &wrap_aad(archive_id),
            },
        )
        .expect("in-memory AEAD")
}

fn unwrap(kek: &[u8; 32], archive_id: &[u8; 16], wrapped: &[u8]) -> Option<OpenKey> {
    let mut pt = aead(kek)
        .decrypt(
            (&[0u8; 12]).into(),
            Payload {
                msg: wrapped,
                aad: &wrap_aad(archive_id),
            },
        )
        .ok()?;
    let key = <[u8; 32]>::try_from(pt.as_slice()).ok().map(OpenKey);
    pt.zeroize();
    key
}

pub(crate) fn raw_kek(raw: &[u8; 32], archive_id: &[u8; 16]) -> [u8; 32] {
    hkdf(raw, archive_id, b"OM-ARCHIVE-v1 raw-kek")
}

pub fn raw_key_id(raw: &[u8; 32]) -> [u8; 8] {
    let d = Sha256::new()
        .chain_update(b"OM-ARCHIVE-v1 raw-key-id\0")
        .chain_update(raw)
        .finalize();
    let mut out = [0u8; 8];
    out.copy_from_slice(&d[..8]);
    out
}

pub(crate) fn header_mac_key(k: &[u8; 32], archive_id: &[u8; 16]) -> [u8; 32] {
    hkdf(k, archive_id, b"OM-ARCHIVE-v1 header-mac")
}

pub(crate) fn entry_key(k: &[u8; 32], archive_id: &[u8; 16], index: u64) -> [u8; 32] {
    hkdf(
        k,
        archive_id,
        &[b"OM-ARCHIVE-v1 entry".as_slice(), &index.to_be_bytes()].concat(),
    )
}

pub(crate) fn entry_name(index: u64) -> String {
    format!("om-archive-v1/e/{index:08}")
}

fn stream_nonce(counter: u64, last: bool) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[3..11].copy_from_slice(&counter.to_be_bytes());
    n[11] = u8::from(last);
    n
}

/// STREAM: chunks of exactly 64 KiB, the last 0..=64 KiB and flagged; the last is empty only for an empty plaintext.
pub(crate) fn stream_encrypt(key: &[u8; 32], pt: &[u8]) -> Vec<u8> {
    let c = aead(key);
    let chunks = if pt.is_empty() {
        1
    } else {
        pt.len().div_ceil(CHUNK_SIZE)
    };
    let mut out = Vec::with_capacity(pt.len() + chunks * TAG);
    for i in 0..chunks {
        let chunk = &pt[i * CHUNK_SIZE..((i + 1) * CHUNK_SIZE).min(pt.len())];
        let nonce = stream_nonce(i as u64, i + 1 == chunks);
        out.extend(c.encrypt((&nonce).into(), chunk).expect("in-memory AEAD"));
    }
    out
}

pub(crate) fn stream_decrypt(key: &[u8; 32], ct: &[u8]) -> Result<Vec<u8>, ArchiveError> {
    let c = aead(key);
    let full = CHUNK_SIZE + TAG;
    if ct.len() < TAG {
        return Err(ArchiveError::Decrypt);
    }
    let chunks = ct.len().div_ceil(full);
    let mut out = Vec::with_capacity(ct.len());
    for i in 0..chunks {
        let chunk = &ct[i * full..((i + 1) * full).min(ct.len())];
        let last = i + 1 == chunks;
        if chunk.len() < TAG || (last && chunk.len() == TAG && chunks > 1) {
            out.zeroize();
            return Err(ArchiveError::Decrypt);
        }
        match c.decrypt((&stream_nonce(i as u64, last)).into(), chunk) {
            Ok(pt) => out.extend(pt),
            Err(_) => {
                out.zeroize();
                return Err(ArchiveError::Decrypt);
            }
        }
    }
    Ok(out)
}

// ---- header ----

fn map_head(n: usize) -> Vec<u8> {
    let n = n as u64;
    match n {
        0..=23 => vec![0xa0 | n as u8],
        24..=0xff => vec![0xb8, n as u8],
        _ => vec![0xb9, (n >> 8) as u8, n as u8],
    }
}

fn param(r: &Node<'_>, key: &str) -> Result<u32, ArchiveError> {
    u32::try_from(unsigned(req(r, key)?)?).map_err(|_| ArchiveError::KdfParams)
}

/// Parses and checks `header.cbor` (section 6.1, 6.2) without any key: the version, the profile, the chunk size, the
/// recipient set and every KDF cost against `policy`.
pub(crate) fn parse_header<'a>(
    bytes: &'a [u8],
    policy: &KdfPolicy,
) -> Result<Header<'a>, ArchiveError> {
    let v = cbor::decode(bytes)?;
    match req(&v, "format_version").ok().and_then(Node::text) {
        Some("om-archive-v1") => (),
        Some(_) => return Err(ArchiveError::UnsupportedVersion),
        None => return Err(ArchiveError::Schema),
    }
    const KEYS: [&str; 6] = [
        "format_version",
        "profile",
        "archive_id",
        "chunk_size",
        "recipients",
        "header_mac",
    ];
    exact(&v, &KEYS, &[])?;
    if text(req(&v, "profile")?)? != PROFILE {
        return Err(ArchiveError::UnsupportedVersion);
    }
    let archive_id = fixed::<16>(req(&v, "archive_id")?)?;
    if unsigned(req(&v, "chunk_size")?)? != CHUNK_SIZE as u64 {
        return Err(ArchiveError::Schema);
    }
    let mac = fixed::<32>(req(&v, "header_mac")?)?;
    let list = req(&v, "recipients")?.array().ok_or(ArchiveError::Schema)?;
    if list.is_empty() || list.len() > MAX_RECIPIENTS {
        return Err(ArchiveError::Schema);
    }
    let (mut recipients, mut wrapped, mut passphrases) = (Vec::new(), Vec::new(), 0usize);
    for r in list {
        match text(req(r, "type")?)? {
            "passphrase-argon2id" => {
                exact(r, &["type", "salt", "m_kib", "t", "p", "wrapped_key"], &[])?;
                let salt = fixed::<16>(req(r, "salt")?)?;
                let params = Argon2Params {
                    m_kib: param(r, "m_kib")?,
                    t: param(r, "t")?,
                    p: param(r, "p")?,
                };
                passphrases += 1;
                if !policy.accepts(params) || passphrases > policy.max_passphrase_recipients {
                    return Err(ArchiveError::KdfParams);
                }
                wrapped.push(Some(wrapped_key(r)?));
                recipients.push(RecipientInfo::Passphrase { salt, params });
            }
            "raw-key" => {
                exact(r, &["type", "key_id", "wrapped_key"], &[])?;
                let key_id = fixed::<8>(req(r, "key_id")?)?;
                wrapped.push(Some(wrapped_key(r)?));
                recipients.push(RecipientInfo::RawKey { key_id });
            }
            // ADR-0310 rule 4: skipped, still authenticated by the header MAC.
            _ => {
                wrapped.push(None);
                recipients.push(RecipientInfo::Unknown);
            }
        }
    }
    if recipients.iter().all(|r| *r == RecipientInfo::Unknown) {
        return Err(ArchiveError::UnknownCritical);
    }
    let pairs = v.map().ok_or(ArchiveError::Schema)?;
    let mut core = map_head(pairs.len() - 1);
    for (k, val) in pairs {
        if k.text() != Some("header_mac") {
            core.extend_from_slice(k.encoded);
            core.extend_from_slice(val.encoded);
        }
    }
    Ok(Header {
        protection: Protection {
            archive_id,
            recipients,
        },
        wrapped,
        mac,
        core,
    })
}

fn wrapped_key<'a>(r: &Node<'a>) -> Result<&'a [u8], ArchiveError> {
    let w = req(r, "wrapped_key")?.bytes().ok_or(ArchiveError::Schema)?;
    if w.len() != WRAPPED_LEN {
        return Err(ArchiveError::Schema);
    }
    Ok(w)
}

/// Unwraps the archive key with the first offered key that fits a recipient, then verifies the header MAC.
pub(crate) fn open_header(h: &Header<'_>, keys: &[ArchiveKey]) -> Result<OpenKey, ArchiveError> {
    let aid = &h.protection.archive_id;
    let mut found = None;
    'recipients: for (info, w) in h.protection.recipients.iter().zip(&h.wrapped) {
        let Some(w) = w else { continue };
        for k in keys {
            let kek = match (info, k) {
                (
                    RecipientInfo::Passphrase { salt, params },
                    ArchiveKey::PassphraseKek {
                        salt: s,
                        params: p,
                        kek,
                    },
                ) if salt == s && params == p => *kek,
                (RecipientInfo::RawKey { key_id }, ArchiveKey::RawKey(raw))
                    if raw_key_id(raw) == *key_id =>
                {
                    raw_kek(raw, aid)
                }
                _ => continue,
            };
            let mut kek = kek;
            let opened = unwrap(&kek, aid, w);
            kek.zeroize();
            if let Some(key) = opened {
                found = Some(key);
                break 'recipients;
            }
        }
    }
    let key = found.ok_or(ArchiveError::NoMatchingKey)?;
    let mut mk = header_mac_key(&key.0, aid);
    let ok = hmac_verify(&mk, &h.core, &h.mac);
    mk.zeroize();
    if !ok {
        return Err(ArchiveError::HeaderMac);
    }
    Ok(key)
}

/// The salt and cost of each passphrase recipient, so the host can derive its key, or `None` for a plain archive. The
/// container, the format entry and the whole header are checked first; nothing secret is needed or returned.
pub fn inspect_protection(
    bytes: &[u8],
    limits: &Limits,
    policy: &KdfPolicy,
) -> Result<Option<Protection>, ArchiveError> {
    let entries = zip::parse(bytes, limits)?;
    crate::check_format(&entries)?;
    match entries.get(1).map(|e| e.name) {
        Some(HEADER_ENTRY) => Ok(Some(parse_header(entries[1].data, policy)?.protection)),
        Some("om-archive-v1/manifest.cbor") => Ok(None),
        _ => Err(ArchiveError::UnexpectedLayout),
    }
}
