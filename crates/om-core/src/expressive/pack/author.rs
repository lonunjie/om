// SPDX-License-Identifier: MPL-2.0
//! ADR-0474: unsigned packs this device writes itself. "My stickers" is one local pack that Core rebuilds on each
//! change; sharing writes the ordinary ADR-0254 pack file. No wire object, field or registry row is added.

use super::*;
use crate::attach::{AttachmentRef, ciphertext_digest, seal};
use crate::expressive::{Kind, Presentation, walk_webp};
use om_codec::Value;
use rand_core::{CryptoRng, RngCore};

pub const MY_STICKERS_MAX: usize = 48;
pub const MY_STICKER_BYTES_MAX: usize = 150 * 1024;
const MY_TITLE: &str = "My stickers";
const LABEL_MAX: usize = 64;

/// The sealed bytes a host must store under `digest` before it commits the change.
pub struct NewSticker {
    pub digest: [u8; 32],
    pub ciphertext: Vec<u8>,
}

/// Drops colour profile, EXIF and XMP chunks, so nothing about the source picture travels with a sticker, whatever the
/// browser's encoder wrote.
fn strip_metadata(input: &[u8]) -> Result<Vec<u8>, Error> {
    if input.len() < 12 || &input[..4] != b"RIFF" || &input[8..12] != b"WEBP" {
        return Err("riff_header");
    }
    let mut out = input[..12].to_vec();
    let mut tail = &input[12..];
    while !tail.is_empty() {
        let head = tail.get(..8).ok_or("chunk_order")?;
        let len = u32::from_le_bytes(head[4..].try_into().expect("four bytes")) as usize;
        let end = len
            .checked_add(8 + (len & 1))
            .filter(|end| *end <= tail.len())
            .ok_or("chunk_order")?;
        let (chunk, rest) = tail.split_at(end);
        tail = rest;
        if !matches!(&chunk[..4], b"ICCP" | b"EXIF" | b"XMP ") {
            let at = out.len();
            out.extend_from_slice(chunk);
            if &chunk[..4] == b"VP8X" && len >= 1 {
                out[at + 8] &= !(0x20 | 0x08 | 0x04);
            }
        }
    }
    let size = u32::try_from(out.len() - 8).map_err(|_| "encoded_size")?;
    out[4..8].copy_from_slice(&size.to_le_bytes());
    Ok(out)
}

fn random<R: RngCore + CryptoRng>(rng: &mut R) -> [u8; 32] {
    let mut out = [0; 32];
    rng.fill_bytes(&mut out);
    out
}

fn label_ok(label: &str) -> Result<&str, Error> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > LABEL_MAX || label.chars().any(char::is_control)
    {
        return Err("label_scalars");
    }
    Ok(label)
}

/// One static sticker as a manifest item, with its sealed bytes.
fn item<R: RngCore + CryptoRng>(
    rng: &mut R,
    item_id: &str,
    label: &str,
    webp: &[u8],
) -> Result<(V, NewSticker), Error> {
    let label = label_ok(label)?;
    let facts = walk_webp(Kind::Sticker, webp)?;
    if facts.frames != 1 {
        return Err("value_range");
    }
    let (blob_id, key) = (random(rng), Zeroizing::new(random(rng)));
    let ciphertext = seal(&key, &blob_id, webp);
    let digest = ciphertext_digest(&ciphertext);
    let asset = AssetRef::new(
        AttachmentRef {
            blob_id,
            media_type: "image/webp".into(),
            plaintext_size: webp.len() as u64,
            ciphertext_digest: digest,
            key: *key,
            locations: Vec::new(),
            filename: None,
            width: Some(facts.width),
            height: Some(facts.height),
            duration_ms: None,
            read_cap: None,
        },
        Presentation::webp(Kind::Sticker, label.into(), Some(label.into())),
    )?;
    let value = V::M(vec![
        (0, V::T(item_id.into())),
        (1, V::U(Kind::Sticker as u64)),
        (2, asset.value()),
        (5, V::T(label.into())),
    ]);
    Ok((value, NewSticker { digest, ciphertext }))
}

fn manifest(pack_id: [u8; 32], title: &str, items: Vec<V>) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(45)),
        (1, V::U(1)),
        (2, V::B(pack_id.to_vec())),
        (3, V::U(1)),
        (5, V::T(title.into())),
        (7, V::A(vec![V::U(1)])),
        (8, V::A(items)),
        (9, V::M(Vec::new())),
    ]))
}

/// An ADR-0254 file for one unsigned first release. `blobs` are the sealed bytes of its items.
fn pack_file(release: &[u8], blobs: impl IntoIterator<Item = Vec<u8>>) -> Vec<u8> {
    let entries = blobs
        .into_iter()
        .map(|body| {
            let digest = Value::Map(vec![
                (Value::Uint(0), Value::Uint(1)),
                (
                    Value::Uint(1),
                    Value::Bytes(ciphertext_digest(&body).to_vec()),
                ),
            ]);
            Value::Map(vec![
                (Value::Text("bytes".into()), Value::Bytes(body)),
                (Value::Text("digest".into()), digest),
            ])
        })
        .collect();
    om_codec::encode(&Value::Map(vec![
        (Value::Uint(1), Value::Text(file::FORMAT.into())),
        (Value::Uint(2), Value::Bytes(release.to_vec())),
        (Value::Uint(3), Value::Array(Vec::new())),
        (Value::Uint(4), Value::Array(entries)),
    ]))
}

/// A complete pack file from `(item id, name, WebP)` rows: how the bundled starter pack is written.
pub fn build_sticker_pack<R: RngCore + CryptoRng>(
    rng: &mut R,
    title: &str,
    rows: &[(&str, &str, &[u8])],
) -> Result<Vec<u8>, Error> {
    let mut items = Vec::new();
    let mut blobs = Vec::new();
    for (item_id, label, webp) in rows {
        let (value, sealed) = item(rng, item_id, label, &strip_metadata(webp)?)?;
        items.push(value);
        blobs.push(sealed.ciphertext);
    }
    let release = manifest(random(rng), title, items);
    Release::parse(&release)?;
    Ok(pack_file(&release, blobs))
}

impl Stored {
    fn items(&self) -> Result<Vec<V>, Error> {
        let Some(manifest) = self.manifest.as_deref() else {
            return Ok(Vec::new());
        };
        let bytes = Zeroizing::new(wire(unhex(manifest))?);
        let body = wire(cbor::decode(&bytes))?;
        Ok(wire(wire(body.get(8))?.a())?.to_vec())
    }
}

fn item_id_of(item: &V) -> &str {
    item.opt(0).and_then(|v| v.t().ok()).unwrap_or_default()
}

impl Packs {
    fn mine(&self) -> Option<&Stored> {
        self.by_id.values().find(|p| p.mine && p.manifest.is_some())
    }

    fn write_mine(&mut self, pack_id: [u8; 32], items: Vec<V>) -> Result<(), Error> {
        let key = hex(&pack_id);
        if items.is_empty() {
            self.by_id.remove(&key);
            return Ok(());
        }
        let bytes = Zeroizing::new(manifest(pack_id, MY_TITLE, items));
        let release = Release::parse(&bytes)?;
        let old = self.by_id.get(&key);
        let mut favourites = old.map(|p| p.favourites.clone()).unwrap_or_default();
        let mut recents = old.map(|p| p.recents.clone()).unwrap_or_default();
        favourites.retain(|id| release.items.contains_key(id));
        recents.retain(|id, _| release.items.contains_key(id));
        self.by_id.insert(
            key,
            Stored {
                manifest: Some(hex(&bytes).into()),
                release_id: release.id,
                sequence: 1,
                pack_id,
                control: None,
                control_envelope_hash: None,
                signed_by: Vec::new(),
                forked_from: None,
                policy: CachePolicy::Full,
                favourites,
                cached: release
                    .items
                    .values()
                    .map(|a| a.attachment.blob_id)
                    .collect(),
                recents,
                mine: true,
            },
        );
        Ok(())
    }

    /// Adds one picture, already cropped and encoded by the host, to "My stickers".
    pub(crate) fn add_sticker<R: RngCore + CryptoRng>(
        &mut self,
        rng: &mut R,
        label: &str,
        webp: &[u8],
    ) -> Result<NewSticker, Error> {
        if webp.len() > MY_STICKER_BYTES_MAX {
            return Err("encoded_size");
        }
        let webp = strip_metadata(webp)?;
        let (pack_id, mut items) = match self.mine() {
            Some(p) => (p.pack_id, p.items()?),
            None => (random(rng), Vec::new()),
        };
        if items.len() >= MY_STICKERS_MAX {
            return Err("pack_full");
        }
        let next = items
            .iter()
            .filter_map(|i| item_id_of(i).parse::<u64>().ok())
            .max()
            .unwrap_or(0)
            + 1;
        let (value, sealed) = item(rng, &format!("{next:012}"), label, &webp)?;
        items.push(value);
        self.write_mine(pack_id, items)?;
        Ok(sealed)
    }

    pub(crate) fn remove_sticker(&mut self, item_id: &str) -> Result<(), Error> {
        let (pack_id, mut items) = match self.mine() {
            Some(p) => (p.pack_id, p.items()?),
            None => return Err("pack_missing"),
        };
        let before = items.len();
        items.retain(|i| item_id_of(i) != item_id);
        if items.len() == before {
            return Err("item_missing_or_duplicate");
        }
        self.write_mine(pack_id, items)
    }

    /// The pack file for an unsigned pack. A signed pack keeps only its control body, not the signed envelope, so it
    /// cannot be written out again. "My stickers" leaves under an ID made from its contents: a later export is then a
    /// new pack to the receiver, not an unsigned update of an earlier one (which installing refuses).
    pub(crate) fn export_file(&self, id: [u8; 32], cached: &[Vec<u8>]) -> Result<Vec<u8>, Error> {
        let p = self.by_id.get(&hex(&id)).ok_or("pack_missing")?;
        let release = self.release(id).ok_or("pack_missing")?;
        if p.control.is_some() || release.sequence != 1 || release.forked_from.is_some() {
            return Err("pack_not_shareable");
        }
        let manifest_hex = p.manifest.as_deref().ok_or("pack_missing")?;
        let mut bytes = wire(unhex(manifest_hex))?;
        if p.mine {
            let items = p.items()?;
            let own = crate::crypto::sha256(&[&cbor::encode(&V::A(items.clone()))]);
            bytes = manifest(own, MY_TITLE, items);
        }
        let by_digest: BTreeMap<_, _> = cached
            .iter()
            .map(|body| (ciphertext_digest(body), body))
            .collect();
        let mut seen = BTreeSet::new();
        let mut blobs = Vec::new();
        for asset in release.items.values() {
            let digest = asset.attachment.ciphertext_digest;
            if seen.insert(digest) {
                blobs.push((*by_digest.get(&digest).ok_or("cache_incomplete")?).clone());
            }
        }
        let file = pack_file(&bytes, blobs);
        // Never write a file this build would itself refuse.
        Packs::default().review_file(&file)?;
        Ok(file)
    }
}

#[cfg(test)]
mod tests;
