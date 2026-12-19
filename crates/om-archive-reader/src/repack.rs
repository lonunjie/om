//! Repacking (ADR-0348): rewrite an archive this reader can open into the newest container this writer produces.
//!
//! Crypto agility for files people keep. The old archive is read and verified in full first (every entry, the manifest,
//! the integrity root and, when encrypted, the header MAC and every chunk). The new archive keeps the manifest's content
//! exactly (export scope, hints, provenance, inventories, extensions) and the payload bytes exactly; only `archive_id`
//! (random per archive, spec section 5), `encryption_profile` and `integrity_root` change. It is then read back with
//! every new key and compared item by item before it is returned. Nothing here touches the caller's old file.
use crate::enc::{self, ArchiveKey};
use crate::writer::{self, C_NULL, Protect, Recipient, WriteError, c_bytes, c_map, c_text};
use crate::{Archive, ArchiveError, KdfPolicy, Limits, cbor, read_full};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RepackError {
    /// The old archive did not open or did not verify.
    Read(ArchiveError),
    /// The new container could not be written (recipients or cost).
    Write(WriteError),
    /// A protected archive would be rewritten without protection. Refused: repacking never lowers protection.
    Downgrade,
    /// The new archive did not read back to the same content. Nothing is returned.
    Verify,
}

impl From<ArchiveError> for RepackError {
    fn from(error: ArchiveError) -> Self {
        Self::Read(error)
    }
}

/// What the old archive was, for the person's report.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repacked {
    pub bytes: Vec<u8>,
    /// The old archive's encryption profile, `None` when it was plain.
    pub from_profile: Option<&'static str>,
}

/// Reads `old` (with `keys` when it is encrypted), verifies it in full, and writes it again under `new_archive_id`,
/// protected by `protect` or plain. `policy` bounds the old header's KDF costs and is used again to read the new archive
/// back.
pub fn repack(
    old: &[u8],
    limits: &Limits,
    keys: &[ArchiveKey],
    policy: &KdfPolicy,
    new_archive_id: [u8; 16],
    protect: Option<&Protect>,
) -> Result<Repacked, RepackError> {
    let (archive, manifest) = if keys.is_empty() {
        read_full(old, limits, None)?
    } else {
        read_full(old, limits, Some((keys, policy)))?
    };
    if archive.encrypted && protect.is_none() {
        return Err(RepackError::Downgrade);
    }
    let manifest = rewrite_manifest(&manifest, new_archive_id, protect.is_some())?;
    let bytes = match protect {
        None => writer::container_plain(
            manifest,
            archive
                .entries
                .iter()
                .map(|e| (e.path.clone(), e.bytes.to_vec())),
        ),
        Some(p) => writer::container_protected(
            &new_archive_id,
            &manifest,
            archive.entries.iter().map(|e| &e.bytes[..]),
            p,
        )
        .map_err(RepackError::Write)?,
    };
    verify(&archive, &bytes, limits, policy, new_archive_id, protect)?;
    Ok(Repacked {
        bytes,
        from_profile: archive.encrypted.then_some(enc::PROFILE),
    })
}

/// The same manifest map with a new `archive_id`, the new mode's `encryption_profile` and the integrity root recomputed
/// over the unchanged inventories (spec section 5.2). Every other value is copied as its exact canonical bytes.
fn rewrite_manifest(
    old: &[u8],
    archive_id: [u8; 16],
    protected: bool,
) -> Result<Vec<u8>, RepackError> {
    let root = cbor::decode(old)?;
    let map = root.map().ok_or(ArchiveError::Schema)?;
    let inventory = |key: &str| root.get(key).map(|n| n.encoded).ok_or(ArchiveError::Schema);
    let mut digest = Sha256::new();
    digest.update(b"OM-ARCHIVE-v1/integrity-root\0");
    digest.update([0x84, 0x50]);
    digest.update(archive_id);
    digest.update(inventory("canonical_object_inventory")?);
    digest.update(inventory("blob_inventory")?);
    digest.update(inventory("record_inventory")?);
    let integrity_root: [u8; 32] = digest.finalize().into();
    let mut pairs = Vec::with_capacity(map.len());
    for (key, value) in map {
        let key = key.text().ok_or(ArchiveError::Schema)?;
        let value = match key {
            "archive_id" => c_bytes(&archive_id),
            "encryption_profile" if protected => c_text(enc::PROFILE),
            "encryption_profile" => C_NULL.to_vec(),
            "integrity_root" => c_bytes(&integrity_root),
            _ => value.encoded.to_vec(),
        };
        pairs.push((key, value));
    }
    Ok(c_map(pairs))
}

/// Reads the new archive back with each of its keys in turn and requires the same items, in the same order, with the
/// same bytes and types, and the same omitted blobs.
fn verify(
    old: &Archive<'_>,
    new: &[u8],
    limits: &Limits,
    policy: &KdfPolicy,
    archive_id: [u8; 16],
    protect: Option<&Protect>,
) -> Result<(), RepackError> {
    let check = |read: Result<Archive<'_>, ArchiveError>| match read {
        Ok(a)
            if a.archive_id == archive_id
                && a.encrypted == protect.is_some()
                && a.entries == old.entries
                && a.missing_blobs == old.missing_blobs =>
        {
            Ok(())
        }
        _ => Err(RepackError::Verify),
    };
    match protect {
        None => check(crate::read_archive(new, limits)),
        Some(p) => {
            let read_policy = KdfPolicy {
                insecure_test_kdf: policy.insecure_test_kdf || p.insecure_test_kdf,
                ..*policy
            };
            for r in &p.recipients {
                let key = match r {
                    Recipient::Passphrase { salt, params, kek } => ArchiveKey::PassphraseKek {
                        salt: *salt,
                        params: *params,
                        kek: *kek,
                    },
                    Recipient::RawKey(raw) => ArchiveKey::RawKey(*raw),
                };
                check(crate::read_archive_keyed(
                    new,
                    limits,
                    std::slice::from_ref(&key),
                    &read_policy,
                ))?;
            }
            Ok(())
        }
    }
}
