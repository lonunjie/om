//! Read-only OM Portable Archive v1: the plain profile and the encrypted profile `OMA-ENC-1` (ADR-0263, ADR-0310).
//! Archive data is not authority. Plain entries borrow directly from caller-owned storage; decrypted entries are owned.
//! Nothing is ever extracted to disk.
#![forbid(unsafe_code)]

mod cbor;
pub mod enc;
mod limits;
mod manifest;
mod zip;
pub use enc::{ArchiveKey, Argon2Params, KdfPolicy, Protection, RecipientInfo, inspect_protection};
pub use limits::Limits;
use std::borrow::Cow;
pub mod foreign;
pub mod import;
pub mod readable;
pub mod rehydrate;
pub mod repack;
pub mod writer;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

/// Stable ZIP error subclasses within the §7 `Zip(<class>)` family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZipError {
    Truncated,
    Structure,
    Flags,
    Compression,
    Path,
    Duplicate,
    Mode,
    Extra,
    Mismatch,
    Crc,
    SizeLimit,
    CountLimit,
    TotalSizeLimit,
}
impl ZipError {
    pub const fn class_name(self) -> &'static str {
        match self {
            Self::Truncated => "Zip(Truncated)",
            Self::Structure => "Zip(Structure)",
            Self::Flags => "Zip(Flags)",
            Self::Compression => "Zip(Compression)",
            Self::Path => "Zip(Path)",
            Self::Duplicate => "Zip(Duplicate)",
            Self::Mode => "Zip(Mode)",
            Self::Extra => "Zip(Extra)",
            Self::Mismatch => "Zip(Mismatch)",
            Self::Crc => "Zip(Crc)",
            Self::SizeLimit => "Zip(SizeLimit)",
            Self::CountLimit => "Zip(CountLimit)",
            Self::TotalSizeLimit => "Zip(TotalSizeLimit)",
        }
    }
}

/// An error exposes only a stable class, not input-derived strings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveError {
    Zip(ZipError),
    NotOmArchive,
    UnsupportedVersion,
    UnexpectedLayout,
    EncryptedUnsupported,
    Cbor,
    Schema,
    UnknownCritical,
    SecretMaterial,
    IntegrityRoot,
    EntrySize,
    EntryHash,
    MissingEntry,
    UnexpectedEntry,
    ManifestSizeLimit,
    /// No offered key opens any recipient. A wrong passphrase and a wrong key look the same by design.
    NoMatchingKey,
    /// The header was changed after it was written.
    HeaderMac,
    /// An encrypted entry fails authentication: truncated, reordered, swapped, replayed or altered.
    Decrypt,
    /// A passphrase cost below the format floor, above its ceiling or above this reader's own ceiling.
    KdfParams,
}
impl ArchiveError {
    pub const fn class_name(self) -> &'static str {
        match self {
            Self::Zip(z) => z.class_name(),
            Self::NotOmArchive => "NotOmArchive",
            Self::UnsupportedVersion => "UnsupportedVersion",
            Self::UnexpectedLayout => "UnexpectedLayout",
            Self::EncryptedUnsupported => "encrypted_unsupported",
            Self::Cbor => "Cbor",
            Self::Schema => "Schema",
            Self::UnknownCritical => "UnknownCritical",
            Self::SecretMaterial => "SecretMaterial",
            Self::IntegrityRoot => "IntegrityRoot",
            Self::EntrySize => "EntrySize",
            Self::EntryHash => "EntryHash",
            Self::MissingEntry => "MissingEntry",
            Self::UnexpectedEntry => "UnexpectedEntry",
            Self::ManifestSizeLimit => "ManifestSizeLimit",
            Self::NoMatchingKey => "NoMatchingKey",
            Self::HeaderMac => "HeaderMac",
            Self::Decrypt => "Decrypt",
            Self::KdfParams => "KdfParams",
        }
    }
}
impl std::fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.class_name())
    }
}
impl std::error::Error for ArchiveError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    CanonicalObject,
    Blob,
    Record,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveEntry<'a> {
    /// Logical path, not a filesystem path.
    pub path: String,
    pub kind: EntryKind,
    /// Unmodified canonical object / blob / record bytes: borrowed from the caller's input in a plain archive, owned
    /// after decryption in an encrypted one.
    pub bytes: Cow<'a, [u8]>,
    /// The manifest's `object_type` (canonical objects) or `record_type` (records); `None` for blobs.
    pub declared_type: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Archive<'a> {
    pub archive_id: [u8; 16],
    pub entries: Vec<ArchiveEntry<'a>>,
    /// Blob logical paths marked `present=false`, not a parse error.
    pub missing_blobs: Vec<String>,
    /// Whether the archive was encrypted (`OMA-ENC-1`).
    pub encrypted: bool,
}

pub(crate) fn check_format(entries: &[zip::ZipEntry<'_>]) -> Result<(), ArchiveError> {
    if entries.first().map(|v| v.name) != Some("om-archive-v1/format") {
        return Err(ArchiveError::NotOmArchive);
    }
    let format = entries[0].data;
    if format != b"om-archive-v1\n" {
        return Err(if format.starts_with(b"om-archive-v") {
            ArchiveError::UnsupportedVersion
        } else {
            ArchiveError::NotOmArchive
        });
    }
    Ok(())
}

/// Fully validates a plain OM-ZIP-v1 archive before returning any payload reference. An encrypted archive returns
/// [`ArchiveError::EncryptedUnsupported`]: open it with [`read_archive_keyed`].
pub fn read_archive<'a>(bytes: &'a [u8], limits: &Limits) -> Result<Archive<'a>, ArchiveError> {
    read(bytes, limits, None)
}

/// Reads a plain or an encrypted archive. For an encrypted one the header is checked against `policy` before any key is
/// tried, the archive key is unwrapped with the first offered key that fits, the header MAC is verified, and every entry
/// is decrypted and checked against the manifest before anything is returned (section 7, all or nothing).
pub fn read_archive_keyed<'a>(
    bytes: &'a [u8],
    limits: &Limits,
    keys: &[ArchiveKey],
    policy: &KdfPolicy,
) -> Result<Archive<'a>, ArchiveError> {
    read(bytes, limits, Some((keys, policy)))
}

fn read<'a>(
    bytes: &'a [u8],
    limits: &Limits,
    keyed: Option<(&[ArchiveKey], &KdfPolicy)>,
) -> Result<Archive<'a>, ArchiveError> {
    read_full(bytes, limits, keyed).map(|(archive, _)| archive)
}

/// Like [`read`], and also returns the verified plain manifest bytes (decrypted for an encrypted archive), for repacking.
pub(crate) fn read_full<'a>(
    bytes: &'a [u8],
    limits: &Limits,
    keyed: Option<(&[ArchiveKey], &KdfPolicy)>,
) -> Result<(Archive<'a>, Vec<u8>), ArchiveError> {
    let entries = zip::parse(bytes, limits)?;
    check_format(&entries)?;
    match entries.get(1).map(|e| e.name) {
        Some(enc::HEADER_ENTRY) => {
            let Some((keys, policy)) = keyed else {
                return Err(ArchiveError::EncryptedUnsupported);
            };
            read_encrypted(&entries, limits, keys, policy)
        }
        Some("om-archive-v1/manifest.cbor") => read_plain(&entries, limits),
        _ => Err(ArchiveError::UnexpectedLayout),
    }
}

fn read_plain<'a>(
    entries: &[zip::ZipEntry<'a>],
    limits: &Limits,
) -> Result<(Archive<'a>, Vec<u8>), ArchiveError> {
    let manifest_bytes = entries[1].data;
    if (manifest_bytes.len() as u64) > limits.max_manifest_size {
        return Err(ArchiveError::ManifestSizeLimit);
    }
    let manifest = manifest::parse(manifest_bytes, None)?;
    let actual = &entries[2..];
    let mut seen = 0usize;
    let mut output = Vec::new();
    for item in &manifest.items {
        if !item.present {
            continue;
        }
        let Some(entry) = actual.get(seen) else {
            return Err(ArchiveError::MissingEntry);
        };
        let expected = format!("om-archive-v1/{}", item.path);
        if entry.name != expected {
            // A swapped (still-present) item is misplaced, not missing.
            if actual[seen + 1..]
                .iter()
                .any(|candidate| candidate.name == expected)
            {
                return Err(ArchiveError::UnexpectedEntry);
            }
            let later = manifest
                .items
                .iter()
                .skip_while(|candidate| candidate.path != item.path)
                .skip(1)
                .any(|candidate| {
                    candidate.present
                        && entry.name.strip_prefix("om-archive-v1/") == Some(candidate.path)
                });
            return Err(if later {
                ArchiveError::MissingEntry
            } else {
                ArchiveError::UnexpectedEntry
            });
        }
        output.push(checked(item, Cow::Borrowed(entry.data))?);
        seen += 1;
    }
    if seen != actual.len() {
        return Err(ArchiveError::UnexpectedEntry);
    }
    Ok((
        Archive {
            archive_id: manifest.archive_id,
            entries: output,
            missing_blobs: manifest.missing_blobs,
            encrypted: false,
        },
        manifest_bytes.to_vec(),
    ))
}

fn read_encrypted<'a>(
    entries: &[zip::ZipEntry<'a>],
    limits: &Limits,
    keys: &[ArchiveKey],
    policy: &KdfPolicy,
) -> Result<(Archive<'a>, Vec<u8>), ArchiveError> {
    let header = enc::parse_header(entries[1].data, policy)?;
    let key = enc::open_header(&header, keys)?;
    let aid = header.protection.archive_id;
    let e0 = entries.get(2).ok_or(ArchiveError::MissingEntry)?;
    if e0.name != enc::entry_name(0) {
        return Err(ArchiveError::UnexpectedEntry);
    }
    let max = limits.max_manifest_size;
    if e0.data.len() as u64 > max + (max / enc::CHUNK_SIZE as u64 + 1) * 16 {
        return Err(ArchiveError::ManifestSizeLimit);
    }
    let mut ek = enc::entry_key(&key.0, &aid, 0);
    let manifest_bytes = enc::stream_decrypt(&ek, e0.data);
    ek.zeroize();
    let manifest_bytes = manifest_bytes?;
    if manifest_bytes.len() as u64 > max {
        return Err(ArchiveError::ManifestSizeLimit);
    }
    let manifest = manifest::parse(&manifest_bytes, Some(aid))?;
    let present: Vec<_> = manifest.items.iter().filter(|i| i.present).collect();
    let actual = &entries[3..];
    if actual.len() != present.len() {
        return Err(if actual.len() < present.len() {
            ArchiveError::MissingEntry
        } else {
            ArchiveError::UnexpectedEntry
        });
    }
    let mut plain = Vec::with_capacity(actual.len());
    for (i, entry) in actual.iter().enumerate() {
        let index = i as u64 + 1;
        if entry.name != enc::entry_name(index) {
            return Err(ArchiveError::UnexpectedEntry);
        }
        let mut ek = enc::entry_key(&key.0, &aid, index);
        let pt = enc::stream_decrypt(&ek, entry.data);
        ek.zeroize();
        plain.push(pt?);
    }
    let mut output = Vec::with_capacity(plain.len());
    for (item, pt) in present.into_iter().zip(plain) {
        output.push(checked(item, Cow::Owned(pt))?);
    }
    let archive = Archive {
        archive_id: manifest.archive_id,
        entries: output,
        missing_blobs: manifest.missing_blobs,
        encrypted: true,
    };
    Ok((archive, manifest_bytes))
}

/// Size, hash and the imported-history shape of one payload item.
fn checked<'a>(
    item: &manifest::InventoryItem<'_>,
    data: Cow<'a, [u8]>,
) -> Result<ArchiveEntry<'a>, ArchiveError> {
    if data.len() as u64 != item.size {
        return Err(ArchiveError::EntrySize);
    }
    if Sha256::digest(&data[..]).as_slice() != item.hash.as_slice() {
        return Err(ArchiveError::EntryHash);
    }
    if item.kind == EntryKind::Record && item.record_type == Some("imported_history") {
        let record = cbor::decode(&data)?;
        if !record
            .array()
            .ok_or(ArchiveError::Schema)?
            .iter()
            .all(|node| node.map().is_some())
        {
            return Err(ArchiveError::Schema);
        }
    }
    Ok(ArchiveEntry {
        path: item.path.to_owned(),
        kind: item.kind,
        bytes: data,
        declared_type: item.object_type.or(item.record_type).map(str::to_owned),
    })
}
