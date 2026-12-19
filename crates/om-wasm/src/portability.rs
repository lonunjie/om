// SPDX-License-Identifier: MPL-2.0
//! Stateless JSON commands for engineering builds. The host supplies protocol verifier verdicts,
//! live facts and time. Archive metadata never supplies any of those facts.

use om_archive_reader::import::{self, Evidence, ImportView, ObjectStatus, Quarantine, Verified};
use om_archive_reader::repack::RepackError;
use om_archive_reader::writer::{self, ExportError, ExportJob, WriteError};
use om_archive_reader::{
    Archive, ArchiveError, ArchiveKey, Argon2Params, EntryKind, KdfPolicy, Limits, RecipientInfo,
    ZipError, inspect_protection, read_archive, read_archive_keyed, readable, rehydrate,
};
use om_core::crypto::rng::{RngCore, system_rng};
use om_core::crypto::{hex, sha256, unhex};
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use zeroize::Zeroize;

macro_rules! error_codes {
    ($($variant:ident => $name:literal, $code:literal);+ $(;)?) => {
        #[derive(Clone, Copy)]
        enum Refusal { $($variant),+, Archive(ArchiveError) }

        impl Refusal {
            fn name(self) -> &'static str {
                match self { $(Self::$variant => $name,)+ Self::Archive(error) => Self::archive_class(error).name() }
            }

            fn code(self) -> u8 {
                match self { $(Self::$variant => $code,)+ Self::Archive(error) => Self::archive_class(error).code() }
            }

            fn response(self) -> Value {
                let mut value = json!({ "refused": self.name(), "code": self.code() });
                if let Self::Archive(error) = self {
                    value["reason"] = json!(error.class_name());
                }
                value
            }
        }

        fn error_registry() -> BTreeMap<&'static str, u8> {
            [$((Refusal::$variant.name(), Refusal::$variant.code())),+]
                .into_iter()
                .collect()
        }
    };
}

error_codes! {
    MalformedRequest => "malformed_request", 1;
    NotAnArchive => "not_an_archive", 2;
    KeyRequired => "key_required", 3;
    InvalidArchive => "invalid_archive", 4;
    IntegrityFailure => "integrity_failure", 5;
    TooLarge => "too_large", 6;
    InvalidScope => "invalid_scope", 7;
    UnauthorizedDevice => "unauthorized_device", 8;
    WrongAccount => "wrong_account", 9;
    WrongKey => "wrong_key", 10;
    WeakProtection => "weak_protection", 11;
}

use Refusal::*;

impl From<ArchiveError> for Refusal {
    fn from(error: ArchiveError) -> Self {
        Self::Archive(error)
    }
}

impl Refusal {
    fn archive_class(error: ArchiveError) -> Self {
        match error {
            ArchiveError::NotOmArchive => NotAnArchive,
            ArchiveError::EncryptedUnsupported => KeyRequired,
            ArchiveError::NoMatchingKey => WrongKey,
            ArchiveError::HeaderMac
            | ArchiveError::Decrypt
            | ArchiveError::IntegrityRoot
            | ArchiveError::EntrySize
            | ArchiveError::EntryHash
            | ArchiveError::Zip(ZipError::Crc) => IntegrityFailure,
            ArchiveError::ManifestSizeLimit
            | ArchiveError::Zip(
                ZipError::SizeLimit | ZipError::CountLimit | ZipError::TotalSizeLimit,
            ) => TooLarge,
            ArchiveError::Zip(_)
            | ArchiveError::UnsupportedVersion
            | ArchiveError::UnexpectedLayout
            | ArchiveError::Cbor
            | ArchiveError::Schema
            | ArchiveError::UnknownCritical
            | ArchiveError::SecretMaterial
            | ArchiveError::MissingEntry
            | ArchiveError::KdfParams
            | ArchiveError::UnexpectedEntry => InvalidArchive,
        }
    }
}

type Reply = Result<Value, Refusal>;

fn bound(count: usize, max: u64) -> Result<(), Refusal> {
    if count as u64 > max {
        return Err(TooLarge);
    }
    Ok(())
}

fn bytes(value: &str, max: u64) -> Result<Vec<u8>, Refusal> {
    bound(value.len().div_ceil(2), max)?;
    if !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(MalformedRequest);
    }
    unhex(value).map_err(|_| MalformedRequest)
}

fn fixed<const N: usize>(value: &str) -> Result<[u8; N], Refusal> {
    if value.len() != 2 * N {
        return Err(MalformedRequest);
    }
    bytes(value, N as u64)?
        .try_into()
        .map_err(|_| MalformedRequest)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Uint {
    Number(u64),
    Decimal(String),
}

impl Uint {
    fn get(self) -> Result<u64, Refusal> {
        match self {
            Self::Number(n) => Ok(n),
            Self::Decimal(s) if s.bytes().all(|b| b.is_ascii_digit()) => {
                s.parse().map_err(|_| MalformedRequest)
            }
            Self::Decimal(_) => Err(MalformedRequest),
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Op {
    Registry,
    /// The public header of an encrypted archive (ADR-0310): what the host derives a key with. Never a secret.
    Protection {
        archive_hex: String,
    },
    /// A fresh salt and the cost for protecting the next export with a passphrase.
    ProtectPlan,
    Inspect {
        archive_hex: String,
        #[serde(default)]
        keys: Vec<Key>,
    },
    ImportReadonly {
        archive_hex: String,
        live_control: Vec<ControlVersion>,
        verdicts: Vec<Verdict>,
        #[serde(default)]
        keys: Vec<Key>,
    },
    ExportPlan {
        candidates: Vec<Candidate>,
        selection: Selection,
        meta: ManifestMeta,
    },
    Export {
        candidates: Vec<Candidate>,
        selection: Selection,
        meta: ManifestMeta,
        protect: Option<Protect>,
    },
    /// Rewrite an archive this Core opens into the newest container and profile (ADR-0348). The old archive is verified
    /// in full first; a protected archive stays protected (`protect` is required for it); the passphrase never reaches
    /// Core, only the key the host derived with a salt from `protect_plan`.
    Repack {
        archive_hex: String,
        #[serde(default)]
        keys: Vec<Key>,
        protect: Option<Protect>,
    },
    ReadableExport {
        conversations: Vec<Conversation>,
        include_disappearing: Option<bool>,
    },
    RehydratePlan {
        view: PlanView,
        items: Vec<RehydrateItem>,
        context: RehydrateContext,
    },
}

pub(crate) fn portability(request: Value) -> Value {
    let Ok(op) = serde_json::from_value(request) else {
        return MalformedRequest.response();
    };
    execute(op, &Limits::default()).unwrap_or_else(Refusal::response)
}

fn execute(op: Op, limits: &Limits) -> Reply {
    match op {
        Op::Registry => Ok(json!({ "errorCodes": error_registry() })),
        Op::Protection { archive_hex } => {
            let bytes = bytes(&archive_hex, limits.max_total_size)?;
            Ok(protection(inspect_protection(&bytes, limits, &policy())?))
        }
        Op::ProtectPlan => {
            let mut salt = [0u8; 16];
            system_rng().fill_bytes(&mut salt);
            issue_salt(salt);
            Ok(json!({ "saltHex": hex(&salt), "kdf": kdf_json(export_params()) }))
        }
        Op::Inspect { archive_hex, keys } => {
            let bytes = bytes(&archive_hex, limits.max_total_size)?;
            Ok(inspect(&open(&bytes, limits, keys)?))
        }
        Op::ImportReadonly {
            archive_hex,
            live_control,
            verdicts,
            keys,
        } => {
            let bytes = bytes(&archive_hex, limits.max_total_size)?;
            let archive = open(&bytes, limits, keys)?;
            let live = Live::new(live_control, limits)?;
            let verifier = Verifier::new(verdicts, limits)?;
            Ok(import_view(import::import_readonly(
                &archive, &live, &verifier,
            )))
        }
        Op::ExportPlan {
            candidates,
            selection,
            meta,
        } => {
            let job = export_job(candidates, selection, meta, limits)?;
            Ok(json!({ "report": report(&job.report) }))
        }
        Op::Export {
            candidates,
            selection,
            meta,
            protect,
        } => {
            let job = export_job(candidates, selection, meta, limits)?;
            export(job, limits, protect.map(Protect::into_writer).transpose()?)
        }
        Op::Repack {
            archive_hex,
            keys,
            protect,
        } => repack(archive_hex, keys, protect, limits),
        Op::ReadableExport {
            conversations,
            include_disappearing,
        } => readable_export(conversations, include_disappearing, limits),
        Op::RehydratePlan {
            view,
            items,
            context,
        } => rehydrate_plan(view, items, context, limits),
    }
}

// ---- the encrypted profile (ADR-0310): the host derives every passphrase key; Core never sees a passphrase ----

/// The reader's policy. A test build (token backup cost) also accepts the committed vectors' token cost.
fn policy() -> KdfPolicy {
    KdfPolicy {
        insecure_test_kdf: test_cost(),
        ..KdfPolicy::default()
    }
}

fn test_cost() -> bool {
    om_core::backup::default_kdf().m_kib < om_archive_reader::enc::DEFAULT_PARAMS.m_kib
}

/// The cost of a new export: 64 MiB and 3 passes, the backup file's and the app lock's. Test builds use their token cost.
fn export_params() -> Argon2Params {
    let k = om_core::backup::default_kdf();
    Argon2Params {
        m_kib: k.m_kib,
        t: k.t,
        p: k.p,
    }
}

fn kdf_json(a: Argon2Params) -> Value {
    json!({ "mKib": a.m_kib, "t": a.t, "p": a.p })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Kdf {
    m_kib: u32,
    t: u32,
    p: u32,
}

impl From<Kdf> for Argon2Params {
    fn from(k: Kdf) -> Self {
        Self {
            m_kib: k.m_kib,
            t: k.t,
            p: k.p,
        }
    }
}

/// A key the host offers: a passphrase key it derived with one recipient's salt and cost, or a raw 32-byte key.
#[derive(Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Key {
    PassphraseKek {
        salt_hex: String,
        kdf: Kdf,
        kek_hex: String,
    },
    RawKey {
        key_hex: String,
    },
}

impl Key {
    fn into_reader(self) -> Result<ArchiveKey, Refusal> {
        Ok(match self {
            Self::PassphraseKek {
                salt_hex,
                kdf,
                kek_hex,
            } => ArchiveKey::PassphraseKek {
                salt: fixed(&salt_hex)?,
                params: kdf.into(),
                kek: fixed(&kek_hex)?,
            },
            Self::RawKey { key_hex } => ArchiveKey::RawKey(fixed(&key_hex)?),
        })
    }
}

/// Salts this module drew in `protect_plan` that no export has used yet (ADR-0344 finding F1). A passphrase
/// recipient's key-encryption key depends only on the passphrase, the salt and the cost, and OMA-ENC-1 wraps the
/// archive key under it with a zero nonce, so two exports under one salt and one passphrase would reuse a ChaCha20
/// keystream and a Poly1305 key. An export therefore takes only a salt issued here, and each salt opens one export.
static ISSUED_SALTS: Mutex<BTreeSet<[u8; 16]>> = Mutex::new(BTreeSet::new());
/// Plans a host may hold open at once; the oldest is forgotten past this.
const MAX_ISSUED_SALTS: usize = 16;

fn issued_salts() -> std::sync::MutexGuard<'static, BTreeSet<[u8; 16]>> {
    ISSUED_SALTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn issue_salt(salt: [u8; 16]) {
    let mut issued = issued_salts();
    // Salts are random, so dropping the smallest drops an arbitrary one, which is all this bound needs.
    while issued.len() >= MAX_ISSUED_SALTS {
        issued.pop_first();
    }
    issued.insert(salt);
}

/// True once for a salt `protect_plan` issued; false for any other salt and for a second use.
fn take_issued_salt(salt: &[u8; 16]) -> bool {
    issued_salts().remove(salt)
}

/// Protection for an export: the salt from `protect_plan` and the key the host derived from the passphrase with it.
/// With `recovery_key`, Core also draws a fresh 32-byte recovery key, adds it as a second (raw-key) recipient and returns
/// it once with the archive for the host to show (ADR-0333). It is never stored here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Protect {
    salt_hex: String,
    kdf: Kdf,
    kek_hex: String,
    #[serde(default)]
    recovery_key: bool,
}

impl Protect {
    fn into_writer(self) -> Result<writer::Protect, Refusal> {
        let params: Argon2Params = self.kdf.into();
        if !policy().accepts(params) {
            return Err(WeakProtection);
        }
        let salt: [u8; 16] = fixed(&self.salt_hex)?;
        if !take_issued_salt(&salt) {
            return Err(WeakProtection);
        }
        let mut recipients = vec![writer::Recipient::Passphrase {
            salt,
            params,
            kek: fixed(&self.kek_hex)?,
        }];
        if self.recovery_key {
            let mut raw = [0u8; 32];
            system_rng().fill_bytes(&mut raw);
            recipients.push(writer::Recipient::RawKey(raw));
            raw.zeroize();
        }
        let mut archive_key = [0u8; 32];
        system_rng().fill_bytes(&mut archive_key);
        Ok(writer::Protect {
            archive_key,
            recipients,
            insecure_test_kdf: test_cost(),
        })
    }

    /// Each recipient's key, offered back to the reader one at a time: the finished archive must open with every one.
    fn reader_keys(p: &writer::Protect) -> Vec<ArchiveKey> {
        p.recipients
            .iter()
            .map(|r| match r {
                writer::Recipient::Passphrase { salt, params, kek } => ArchiveKey::PassphraseKek {
                    salt: *salt,
                    params: *params,
                    kek: *kek,
                },
                writer::Recipient::RawKey(raw) => ArchiveKey::RawKey(*raw),
            })
            .collect()
    }

    /// The recovery key to show the person once, if this export has one.
    fn recovery_key_hex(p: &writer::Protect) -> Option<String> {
        p.recipients.iter().find_map(|r| match r {
            writer::Recipient::RawKey(raw) => Some(hex(raw)),
            writer::Recipient::Passphrase { .. } => None,
        })
    }
}

fn open<'a>(bytes: &'a [u8], limits: &Limits, keys: Vec<Key>) -> Result<Archive<'a>, Refusal> {
    if keys.is_empty() {
        return Ok(read_archive(bytes, limits)?);
    }
    bound(keys.len(), 16)?;
    let keys = keys
        .into_iter()
        .map(Key::into_reader)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(read_archive_keyed(bytes, limits, &keys, &policy())?)
}

fn protection(p: Option<om_archive_reader::Protection>) -> Value {
    let Some(p) = p else {
        return json!({ "protected": false });
    };
    let recipients: Vec<Value> = p
        .recipients
        .iter()
        .map(|r| match r {
            RecipientInfo::Passphrase { salt, params } => {
                json!({ "type": "passphrase", "saltHex": hex(salt), "kdf": kdf_json(*params) })
            }
            RecipientInfo::RawKey { key_id } => {
                json!({ "type": "raw_key", "keyIdHex": hex(key_id) })
            }
            RecipientInfo::Unknown => json!({ "type": "unknown" }),
        })
        .collect();
    json!({ "protected": true, "archiveId": hex(&p.archive_id), "recipients": recipients })
}

fn inspect(archive: &Archive<'_>) -> Value {
    let mut objects = 0;
    let mut blobs = 0;
    let mut records = 0;
    for entry in &archive.entries {
        match entry.kind {
            EntryKind::CanonicalObject => objects += 1,
            EntryKind::Blob => blobs += 1,
            EntryKind::Record => records += 1,
        }
    }
    json!({
        "manifest": {
            "formatVersion": "om-archive-v1", "archiveId": hex(&archive.archive_id),
            "encryptionProfile": if archive.encrypted { json!(om_archive_reader::enc::PROFILE) } else { Value::Null },
            "objects": objects, "blobs": blobs + archive.missing_blobs.len(),
            "records": records, "missingBlobs": archive.missing_blobs,
        },
        "modes": { "read_only": "available", "same_account": "requires_live_validation" },
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ControlVersion {
    stream: String,
    version: Uint,
}

struct Live(BTreeMap<String, u64>);

impl Live {
    fn new(facts: Vec<ControlVersion>, limits: &Limits) -> Result<Self, Refusal> {
        bound(facts.len(), limits.max_entries)?;
        let mut versions = BTreeMap::new();
        for ControlVersion { stream, version } in facts {
            if versions.insert(stream, version.get()?).is_some() {
                return Err(MalformedRequest);
            }
        }
        Ok(Self(versions))
    }
}

impl import::LiveControl for Live {
    fn live_version(&self, stream: &str) -> Option<u64> {
        self.0.get(stream).copied()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum EvidenceIn {
    ForeignIdentityLink,
    BridgeAttestation,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VerifiedIn {
    control: Option<ControlVersion>,
    evidence: Option<EvidenceIn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Verdict {
    object_type: String,
    sha256: String,
    verified: Option<VerifiedIn>,
}

/// A verdict binds the exact object bytes and their declared type. Missing verdicts fail closed.
struct Verifier(BTreeMap<String, BTreeMap<[u8; 32], Option<Verified>>>);

impl Verifier {
    fn new(verdicts: Vec<Verdict>, limits: &Limits) -> Result<Self, Refusal> {
        bound(verdicts.len(), limits.max_entries)?;
        let mut by_type = BTreeMap::<_, BTreeMap<_, _>>::new();
        for verdict in verdicts {
            let verified = verdict
                .verified
                .map(|v| {
                    let control = v
                        .control
                        .map(|c| Ok::<_, Refusal>((c.stream, c.version.get()?)))
                        .transpose()?;
                    let evidence = v.evidence.map(|e| match e {
                        EvidenceIn::ForeignIdentityLink => Evidence::ForeignIdentityLink,
                        EvidenceIn::BridgeAttestation => Evidence::BridgeAttestation,
                    });
                    Ok::<_, Refusal>(Verified { control, evidence })
                })
                .transpose()?;
            if by_type
                .entry(verdict.object_type)
                .or_default()
                .insert(fixed(&verdict.sha256)?, verified)
                .is_some()
            {
                return Err(MalformedRequest);
            }
        }
        Ok(Self(by_type))
    }
}

impl import::ObjectVerifier for Verifier {
    fn verify(&self, declared_type: &str, bytes: &[u8]) -> Option<Verified> {
        self.0.get(declared_type)?.get(&sha256(&[bytes]))?.clone()
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Status {
    VerifiedHistory,
    StaleControl { archived: Uint, live: Uint },
    ControlNeedsLiveValidation { archived: Uint },
    Unverified,
}

impl Status {
    fn into_reader(self) -> Result<ObjectStatus, Refusal> {
        Ok(match self {
            Self::VerifiedHistory => ObjectStatus::VerifiedHistory,
            Self::StaleControl { archived, live } => ObjectStatus::StaleControl {
                archived: archived.get()?,
                live: live.get()?,
            },
            Self::ControlNeedsLiveValidation { archived } => {
                ObjectStatus::ControlNeedsLiveValidation {
                    archived: archived.get()?,
                }
            }
            Self::Unverified => ObjectStatus::Unverified,
        })
    }
}

fn status(value: ObjectStatus) -> Value {
    match value {
        ObjectStatus::VerifiedHistory => json!({ "kind": "verified_history" }),
        ObjectStatus::StaleControl { archived, live } => json!({
            "kind": "stale_control", "archived": archived.to_string(), "live": live.to_string(),
        }),
        ObjectStatus::ControlNeedsLiveValidation { archived } => json!({
            "kind": "control_needs_live_validation", "archived": archived.to_string(),
        }),
        ObjectStatus::Unverified => json!({ "kind": "unverified" }),
    }
}

fn quarantine(reason: Quarantine) -> &'static str {
    match reason {
        Quarantine::NotAMap => "not_a_map",
        Quarantine::NativeAuthorshipClaim(_) => "native_authorship_claim",
        Quarantine::UnknownField(_) => "unknown_field",
        Quarantine::MissingField(_) => "missing_field",
        Quarantine::UnknownProvenance => "unknown_provenance",
        Quarantine::Malformed => "malformed",
    }
}

fn import_view(view: ImportView) -> Value {
    json!({
        "objects": view.objects.into_iter().map(|(path, value)| {
            json!({ "path": path, "status": status(value) })
        }).collect::<Vec<_>>(),
        "records": view.records.into_iter().map(|r| json!({
            "importedRecordId": r.imported_record_id,
            "sourceNetworkNamespace": r.source_network_namespace,
            "claimedLevel": r.claimed_level,
            "effectiveLevel": r.effective_level,
            "downgraded": r.downgraded,
        })).collect::<Vec<_>>(),
        "quarantined": view.quarantined.into_iter().map(|(path, index, reason)| json!({
            "path": path, "index": index, "reason": quarantine(reason),
        })).collect::<Vec<_>>(),
        "missingBlobs": view.missing_blobs,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestMeta {
    archive_id: String,
    export_scope_hex: String,
    // Preserve the writer's distinction between omitted and explicit null.
    #[serde(default, deserialize_with = "present_hint")]
    source_account_hint: Option<Option<String>>,
    included_conversations: Option<Vec<String>>,
    generated_at_hint: Uint,
    exporter_implementation: Option<String>,
    provenance_profiles: Vec<String>,
}

fn present_hint<'de, D: serde::Deserializer<'de>>(
    de: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(de).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    conversations: Option<BTreeSet<String>>,
    from: Option<Uint>,
    to: Option<Uint>,
    include_blobs: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Candidate {
    item: Item,
    conversation: Option<String>,
    time: Option<Uint>,
    disappearing: bool,
    view_once: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Item {
    Object {
        object_type: String,
        bytes_hex: String,
    },
    Blob {
        blob_id: String,
        media_type: String,
        bytes_hex: Option<String>,
        declared: Option<DeclaredBlob>,
    },
    Record {
        record_type: String,
        stem: String,
        bytes_hex: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeclaredBlob {
    size: Uint,
    sha256: String,
}

impl Item {
    fn into_reader(self, limits: &Limits, total: &mut u64) -> Result<writer::Item, Refusal> {
        let mut decode = |value: String| {
            *total = total
                .checked_add(value.len().div_ceil(2) as u64)
                .ok_or(TooLarge)?;
            if *total > limits.max_total_size {
                return Err(TooLarge);
            }
            bytes(&value, limits.max_entry_size)
        };
        Ok(match self {
            Self::Object {
                object_type,
                bytes_hex,
            } => writer::Item::Object {
                object_type,
                bytes: decode(bytes_hex)?,
            },
            Self::Blob {
                blob_id,
                media_type,
                bytes_hex,
                declared,
            } => writer::Item::Blob {
                blob_id: fixed(&blob_id)?,
                media_type,
                bytes: bytes_hex.map(decode).transpose()?,
                declared: declared
                    .map(|d| Ok::<_, Refusal>((d.size.get()?, fixed(&d.sha256)?)))
                    .transpose()?,
            },
            Self::Record {
                record_type,
                stem,
                bytes_hex,
            } => writer::Item::Record {
                record_type,
                stem,
                bytes: decode(bytes_hex)?,
            },
        })
    }
}

fn export_job(
    candidates: Vec<Candidate>,
    selection: Selection,
    meta: ManifestMeta,
    limits: &Limits,
) -> Result<ExportJob, Refusal> {
    bound(candidates.len(), limits.max_entries)?;
    let from = selection.from.map(Uint::get).transpose()?;
    let to = selection.to.map(Uint::get).transpose()?;
    if matches!((from, to), (Some(from), Some(to)) if from > to) {
        return Err(InvalidScope);
    }
    let selection = writer::Selection {
        conversations: selection.conversations,
        from,
        to,
        include_blobs: selection.include_blobs,
    };
    let meta = writer::ManifestMeta {
        archive_id: fixed(&meta.archive_id)?,
        export_scope: bytes(&meta.export_scope_hex, limits.max_manifest_size)?,
        source_account_hint: meta.source_account_hint,
        included_conversations: meta.included_conversations,
        generated_at_hint: meta.generated_at_hint.get()?,
        exporter_implementation: meta.exporter_implementation,
        provenance_profiles: meta.provenance_profiles,
    };
    let mut total = 0;
    let candidates = candidates
        .into_iter()
        .map(|c| {
            Ok(writer::Candidate {
                item: c.item.into_reader(limits, &mut total)?,
                conversation: c.conversation,
                time: c.time.map(Uint::get).transpose()?,
                disappearing: c.disappearing,
                view_once: c.view_once,
            })
        })
        .collect::<Result<_, Refusal>>()?;
    Ok(ExportJob::plan(meta, candidates, &selection))
}

fn report(report: &writer::PortabilityReport) -> Value {
    let excluded: BTreeMap<_, _> = report
        .excluded
        .iter()
        .map(|(reason, count)| {
            (
                match reason {
                    writer::Excluded::SecretType => "secret_type",
                    writer::Excluded::ViewOnce => "view_once",
                    writer::Excluded::Disappearing => "disappearing",
                    writer::Excluded::NotSelected => "not_selected",
                },
                count,
            )
        })
        .collect();
    json!({
        "objects": report.objects, "blobs": report.blobs, "records": report.records,
        "omittedBlobs": report.omitted_blobs, "excluded": excluded,
    })
}

/// ExportJob retains the payload bytes for this whole synchronous operation.
struct MemoryStage<'a> {
    paths: BTreeSet<String>,
    limits: &'a Limits,
    archive_hex: Option<String>,
    expected_items: usize,
    /// For a protected export, the key that must open the finished archive.
    keys: Vec<ArchiveKey>,
}

impl writer::Staging for MemoryStage<'_> {
    type Error = Refusal;

    fn stage(&mut self, path: &str, _bytes: &[u8]) -> Result<(), Self::Error> {
        self.paths.insert(path.to_owned());
        Ok(())
    }

    fn is_durable(&self, path: &str) -> bool {
        self.paths.contains(path)
    }

    fn publish(&mut self, archive: &[u8]) -> Result<(), Self::Error> {
        // The writer accepts opaque metadata and record bytes. Verify the complete result before returning it.
        bound(archive.len(), self.limits.max_total_size)?;
        let verified = if self.keys.is_empty() {
            read_archive(archive, self.limits)?
        } else {
            // Every recipient must open it on its own, so a recovery key that does not work is never shown.
            let (last, rest) = self.keys.split_last().ok_or(InvalidArchive)?;
            for key in rest {
                read_archive_keyed(archive, self.limits, core::slice::from_ref(key), &policy())?;
            }
            read_archive_keyed(archive, self.limits, core::slice::from_ref(last), &policy())?
        };
        // The writer coalesces duplicate paths. Refuse ambiguous input instead of returning inaccurate counts.
        if verified.entries.len() + verified.missing_blobs.len() != self.expected_items {
            return Err(InvalidScope);
        }
        self.archive_hex = Some(hex(archive));
        Ok(())
    }

    fn discard(&mut self) {
        self.paths.clear();
        self.archive_hex = None;
    }
}

impl From<ExportError<Refusal>> for Refusal {
    fn from(error: ExportError<Refusal>) -> Self {
        match error {
            ExportError::Staging(e) => e,
            ExportError::Write(WriteError::TooManyItems) => TooLarge,
            ExportError::Write(WriteError::KdfParams | WriteError::Recipients) => WeakProtection,
            ExportError::Write(_) | ExportError::NotDurable(_) => InvalidArchive,
        }
    }
}

fn export(job: ExportJob, limits: &Limits, protect: Option<writer::Protect>) -> Reply {
    let mut stage = MemoryStage {
        paths: BTreeSet::new(),
        limits,
        archive_hex: None,
        expected_items: job.report.objects + job.report.blobs + job.report.records,
        keys: protect
            .as_ref()
            .map(Protect::reader_keys)
            .unwrap_or_default(),
    };
    job.stage_all(&mut stage)?;
    let report = match &protect {
        None => job.finish(&mut stage)?,
        Some(p) => job.finish_protected(&mut stage, p)?,
    };
    let mut reply = json!({ "archiveHex": stage.archive_hex.take().ok_or(InvalidArchive)?, "report": self::report(&report) });
    if let Some(key) = protect.as_ref().and_then(Protect::recovery_key_hex) {
        reply["recoveryKeyHex"] = Value::String(key);
    }
    Ok(reply)
}

/// ADR-0348: verify the old archive in full, write it again with a fresh archive ID (and, when protected, a fresh archive
/// key and the salt this Core issued), read it back with every new key, and only then hand it over.
fn repack(archive_hex: String, keys: Vec<Key>, protect: Option<Protect>, limits: &Limits) -> Reply {
    let old = bytes(&archive_hex, limits.max_total_size)?;
    bound(keys.len(), 16)?;
    let keys = keys
        .into_iter()
        .map(Key::into_reader)
        .collect::<Result<Vec<_>, _>>()?;
    let from = protection(inspect_protection(&old, limits, &policy())?);
    let protect = protect.map(Protect::into_writer).transpose()?;
    let mut archive_id = [0u8; 16];
    system_rng().fill_bytes(&mut archive_id);
    let out = om_archive_reader::repack::repack(
        &old,
        limits,
        &keys,
        &policy(),
        archive_id,
        protect.as_ref(),
    )
    .map_err(|error| match error {
        RepackError::Read(e) => Refusal::from(e),
        RepackError::Write(WriteError::TooManyItems) => TooLarge,
        RepackError::Write(_) | RepackError::Downgrade => WeakProtection,
        RepackError::Verify => IntegrityFailure,
    })?;
    let mut reply = json!({
        "archiveHex": hex(&out.bytes),
        "from": { "encryptionProfile": out.from_profile, "protection": from },
        "to": {
            "formatVersion": "om-archive-v1",
            "encryptionProfile": protect.as_ref().map(|_| om_archive_reader::enc::PROFILE),
            "archiveId": hex(&archive_id),
        },
    });
    if let Some(key) = protect.as_ref().and_then(Protect::recovery_key_hex) {
        reply["recoveryKeyHex"] = Value::String(key);
    }
    Ok(reply)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Conversation {
    title: String,
    messages: Vec<Message>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Message {
    time: String,
    author: String,
    text: String,
    disappearing: bool,
    view_once: bool,
}

fn readable_export(
    conversations: Vec<Conversation>,
    include_disappearing: Option<bool>,
    limits: &Limits,
) -> Reply {
    bound(conversations.len(), limits.max_entries)?;
    let mut messages = 0u64;
    let conversations = conversations
        .into_iter()
        .map(|c| {
            messages += c.messages.len() as u64;
            if messages > limits.max_entries {
                return Err(TooLarge);
            }
            let messages = c
                .messages
                .into_iter()
                .map(|m| readable::Message {
                    time: m.time,
                    author: m.author,
                    text: m.text,
                    disappearing: m.disappearing,
                    view_once: m.view_once,
                })
                .collect();
            Ok((c.title, messages))
        })
        .collect::<Result<Vec<_>, Refusal>>()?;
    let result = readable::export(&conversations, include_disappearing);
    let mut total = 0;
    let mut files = Vec::new();
    for (path, bytes) in result.files {
        bound(bytes.len(), limits.max_entry_size)?;
        total += bytes.len() as u64;
        if total > limits.max_total_size {
            return Err(TooLarge);
        }
        files.push(json!({ "path": path, "bytesHex": hex(&bytes) }));
    }
    Ok(json!({
        "files": files,
        "disappearingChoice": match result.disappearing_choice {
            readable::DisappearingChoice::Excluded => "excluded",
            readable::DisappearingChoice::IncludedExplicitly => "included_explicitly",
        },
        "excludedDisappearing": result.excluded_disappearing,
        "excludedViewOnce": result.excluded_view_once,
        "isMigrationFormat": result.is_migration_format,
        "warning": result.warning,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanView {
    objects: Vec<ViewObject>,
    // The reader's planner uses only object statuses.
    #[serde(rename = "records")]
    _records: IgnoredAny,
    #[serde(rename = "quarantined")]
    _quarantined: IgnoredAny,
    #[serde(rename = "missingBlobs")]
    _missing_blobs: IgnoredAny,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ViewObject {
    path: String,
    status: Status,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RehydrateItem {
    id: String,
    view_once: bool,
    expiry: Option<Uint>,
    device: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RehydrateContext {
    authorized_device: bool,
    account_matches: bool,
    now: Uint,
    can_enforce_expiry: bool,
    live_control: Vec<ControlVersion>,
    revoked_devices: Vec<String>,
}

fn rehydrate_plan(
    view: PlanView,
    items: Vec<RehydrateItem>,
    context: RehydrateContext,
    limits: &Limits,
) -> Reply {
    bound(view.objects.len(), limits.max_entries)?;
    bound(items.len(), limits.max_entries)?;
    bound(context.revoked_devices.len(), limits.max_entries)?;
    let view = ImportView {
        objects: view
            .objects
            .into_iter()
            .map(|o| Ok((o.path, o.status.into_reader()?)))
            .collect::<Result<_, Refusal>>()?,
        ..Default::default()
    };
    let items = items
        .into_iter()
        .map(|i| {
            Ok(rehydrate::Item {
                id: i.id,
                view_once: i.view_once,
                expiry: i.expiry.map(Uint::get).transpose()?,
                device: i.device,
            })
        })
        .collect::<Result<Vec<_>, Refusal>>()?;
    let live = Live::new(context.live_control, limits)?;
    let context = rehydrate::Context {
        authorized_device: context.authorized_device,
        account_matches: context.account_matches,
        now: context.now.get()?,
        can_enforce_expiry: context.can_enforce_expiry,
        live: &live,
        revoked_devices: &context.revoked_devices,
    };
    let plan = rehydrate::plan(&view, &items, &context).map_err(|reason| match reason {
        rehydrate::Refusal::NotAuthorizedDevice => UnauthorizedDevice,
        rehydrate::Refusal::WrongAccount => WrongAccount,
    })?;
    Ok(json!({
        "import": plan.import,
        "scheduleDeletion": plan.schedule_deletion.into_iter().map(|(id, expiry)| (id, expiry.to_string())).collect::<Vec<_>>(),
        "droppedExpired": plan.dropped_expired,
        "refusedViewOnce": plan.refused_view_once,
        "skippedUnenforceable": plan.skipped_unenforceable,
        "historyOnlyRevokedDevice": plan.history_only_revoked_device,
        "needsLiveValidation": plan.needs_live_validation,
        "staleControl": plan.stale_control,
        "freshSessionsRequired": plan.fresh_sessions_required,
    }))
}
