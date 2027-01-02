// SPDX-License-Identifier: MPL-2.0
//! ADR-0478: GIFs a person saved on this device. The bytes are sealed under a fresh key like a pack item and kept by the
//! host; the key stays in the pack inventory record. No wire object, field or registry row is added.

use super::*;
use crate::attach::{AttachmentRef, ciphertext_digest, seal};
use rand_core::{CryptoRng, RngCore};

pub const SAVED_GIFS_MAX: usize = 24;
pub const SAVED_GIF_BYTES_MAX: usize = 4 * 1024 * 1024;
const TITLE_MAX: usize = 120;
const CREDIT_MAX: usize = 600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SavedGif {
    /// Digest of the sealed bytes, in hex: the name the host stores them under.
    id: String,
    title: String,
    credit: String,
    blob_id: [u8; 32],
    key: SecretHex,
    pub(super) digest: [u8; 32],
    size: u64,
}

#[derive(Debug, Serialize)]
pub struct SavedGifView {
    pub id: String,
    pub title: String,
    pub credit: String,
    pub size: u64,
}

fn clean(text: &str, max: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

impl SavedGif {
    fn attachment(&self) -> Result<AttachmentRef, Error> {
        let key: [u8; 32] = wire(unhex(&self.key))?
            .try_into()
            .map_err(|_| "key_length")?;
        Ok(AttachmentRef {
            blob_id: self.blob_id,
            media_type: "image/gif".into(),
            plaintext_size: self.size,
            ciphertext_digest: self.digest,
            key,
            locations: Vec::new(),
            filename: None,
            width: None,
            height: None,
            duration_ms: None,
            read_cap: None,
        })
    }
}

impl Packs {
    /// Keeps one GIF. The host stores the returned sealed bytes before it commits.
    pub(crate) fn save_gif<R: RngCore + CryptoRng>(
        &mut self,
        rng: &mut R,
        title: &str,
        credit: &str,
        gif: &[u8],
    ) -> Result<NewSticker, Error> {
        if !(gif.starts_with(b"GIF87a") || gif.starts_with(b"GIF89a")) {
            return Err("media_type");
        }
        if gif.len() > SAVED_GIF_BYTES_MAX {
            return Err("encoded_size");
        }
        if self.gifs.len() >= SAVED_GIFS_MAX {
            return Err("pack_full");
        }
        let (mut blob_id, mut key) = ([0; 32], Zeroizing::new([0; 32]));
        rng.fill_bytes(&mut blob_id);
        rng.fill_bytes(key.as_mut());
        let ciphertext = seal(&key, &blob_id, gif);
        let digest = ciphertext_digest(&ciphertext);
        self.gifs.push(SavedGif {
            id: hex(&digest),
            title: clean(title, TITLE_MAX),
            credit: clean(credit, CREDIT_MAX),
            blob_id,
            key: hex(key.as_ref()).into(),
            digest,
            size: gif.len() as u64,
        });
        Ok(NewSticker { digest, ciphertext })
    }

    pub(crate) fn remove_gif(&mut self, id: &str) -> Result<(), Error> {
        let before = self.gifs.len();
        self.gifs.retain(|g| g.id != id);
        if self.gifs.len() == before {
            return Err("item_missing_or_duplicate");
        }
        Ok(())
    }

    /// Newest first.
    pub(crate) fn saved_gifs(&self) -> Vec<SavedGifView> {
        self.gifs
            .iter()
            .rev()
            .map(|g| SavedGifView {
                id: g.id.clone(),
                title: g.title.clone(),
                credit: g.credit.clone(),
                size: g.size,
            })
            .collect()
    }

    pub(crate) fn open_gif(&self, id: &str, ciphertext: &[u8]) -> Result<Vec<u8>, Error> {
        let saved = self
            .gifs
            .iter()
            .find(|g| g.id == id)
            .ok_or("item_missing_or_duplicate")?;
        saved
            .attachment()?
            .open(ciphertext)
            .map_err(|_| "cache_incomplete")
    }
}
