// SPDX-License-Identifier: MPL-2.0
//! ADR-0357: an optional profile photo. The person's own photo travels to each contact as a Core-local in-session
//! payload (kind 23) on the existing 1:1 session, so only the contact's devices can read it; a Beacon carries it only as
//! sealed ciphertext, like any message. A client that does not know kind 23 ignores it like any unknown kind.
//!
//! Payload: `{0: 23, 1: 1, 2: seq, ? 3: media_type, ? 4: bytes}`. Keys 3 and 4 come together; both absent removes the
//! photo. The receiver keeps only a strictly newer sequence, so a late or repeated copy never brings back an old photo.
//!
//! The person's own devices keep one photo between them over their sibling sessions, as a preference record with its
//! own codec (kind 14, ADR-0156), which a client that does not know it consumes and ignores:
//! `{0: 14, 1: codec, 2: 1, 3: account_id, 4: seq, ? 5: media_type, ? 6: bytes}`. The newest `seq` wins.
//!
//! `photo_sent` records what each target has: the ConversationID for a contact's first device, `conversation/device`
//! for each further device of a contact, and `self/device` for each of our own.
use super::*;

pub(super) const KIND_PROFILE_PHOTO: u64 = 23;
const VERSION: u64 = 1;
pub(super) const OWN_PHOTO_CODEC: [u8; 32] = [
    0x6b, 0x1d, 0x0a, 0x93, 0x5e, 0x27, 0xc4, 0x4f, 0x88, 0x3c, 0x71, 0xd9, 0x02, 0xbb, 0x6a, 0x15,
    0xe0, 0x49, 0x9c, 0x36, 0xf7, 0x58, 0x21, 0xad, 0x4e, 0x83, 0xc5, 0x1a, 0x70, 0x2f, 0xd6, 0x94,
];
/// The largest photo Core stores or sends. The client resizes and re-encodes on the device well under this (about
/// 256 by 256 pixels), which also drops EXIF and location metadata; one photo fits one deposit with room to spare.
pub const MAX_PHOTO_BYTES: usize = 32 * 1024;
/// Contacts handed the current photo per transaction, so a person with many contacts spreads the work.
const PER_PASS: usize = 8;

/// Whether `bytes` is a picture of `media_type` Core accepts: WebP, JPEG or PNG by its own signature, within the cap.
pub fn valid_photo(media_type: &str, bytes: &[u8]) -> bool {
    if bytes.len() < 16 || bytes.len() > MAX_PHOTO_BYTES {
        return false;
    }
    match media_type {
        "image/webp" => bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        _ => false,
    }
}

fn photo_payload(p: &ProfilePhoto) -> Option<Vec<u8>> {
    let mut fields = vec![
        (0, V::U(KIND_PROFILE_PHOTO)),
        (1, V::U(VERSION)),
        (2, V::U(p.seq)),
    ];
    if let (Some(media_type), Some(data)) = (&p.media_type, &p.data) {
        fields.push((3, V::T(media_type.clone())));
        fields.push((4, V::B(crypto::unhex(data).ok()?)));
    }
    Some(cbor::encode(&V::M(fields)))
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// `SetProfilePhoto`: both `media_type` and `data` (hex) set a photo, neither removes it. Anything else, or a picture
    /// that fails [`valid_photo`], is refused. Not destructive: the person can set it again at any time.
    pub(super) fn set_profile_photo(
        &mut self,
        media_type: Option<&str>,
        data: Option<&str>,
    ) -> OutcomeClass {
        let invalid = OutcomeClass::Rejected {
            reason: RejectReason::Invalid,
        };
        let (media_type, data) = match (media_type, data) {
            (Some(t), Some(d)) => {
                let Ok(bytes) = crypto::unhex(d) else {
                    return invalid;
                };
                if !valid_photo(t, &bytes) {
                    return invalid;
                }
                (Some(t.to_string()), Some(hex(&bytes)))
            }
            (None, None) => (None, None),
            _ => return invalid,
        };
        let current = self.st.app.my_photo.clone().unwrap_or_default();
        if current.media_type == media_type && current.data == data {
            return OutcomeClass::Committed;
        }
        self.st.app.my_photo = Some(ProfilePhoto {
            seq: current.seq + 1,
            media_type,
            data,
        });
        self.sync_photos();
        OutcomeClass::Committed
    }

    /// Hands the current photo (or its removal) to our own other devices, and to every device of every active contact
    /// that does not have this version yet, a few per transaction. A device linked or a contact made later gets it on a
    /// later pass.
    pub(super) fn sync_photos(&mut self) {
        let Some(mine) = self.st.app.my_photo.clone() else {
            return;
        };
        self.sync_own_photo(&mine);
        let Some(payload) = photo_payload(&mine) else {
            return;
        };
        let has = |key: &str| self.st.app.photo_sent.get(key).copied().unwrap_or(0) >= mine.seq;
        let mut due: Vec<(String, Option<String>)> = vec![];
        for r in self.st.app.relationships.values() {
            if r.state != RelState::Active || r.blocked || r.peer_closed_at.is_some() {
                continue;
            }
            if !has(&r.id) {
                due.push((r.id.clone(), None));
            }
            for (dev, sibling) in self.conv_devices(r) {
                if !sibling && !has(&format!("{}/{dev}", r.id)) {
                    due.push((r.id.clone(), Some(dev)));
                }
            }
        }
        let mut handed = 0;
        for (conv, dev) in due {
            if handed >= PER_PASS {
                break;
            }
            let purpose = Purpose::DepositKeys {
                conversation_id: conv.clone(),
            };
            let (key, sent) = match dev {
                None => (conv.clone(), self.send_control(&conv, &payload, purpose)),
                Some(dev) => {
                    if !self.ensure_dev(&conv, &dev, false) {
                        continue;
                    }
                    let sent = self
                        .with_dev(&conv, &dev, |tx| tx.send_control(&conv, &payload, purpose))
                        .unwrap_or(false);
                    if !sent {
                        self.want_session(&conv, &dev);
                    }
                    (format!("{conv}/{dev}"), sent)
                }
            };
            if sent {
                self.st.app.photo_sent.insert(key, mine.seq);
                handed += 1;
            }
        }
    }

    fn sync_own_photo(&mut self, mine: &ProfilePhoto) {
        let Some(me) = self.st.device.as_ref() else {
            return;
        };
        let due: Vec<String> = me
            .peer_devices
            .iter()
            .filter(|p| p.3 && p.1 == me.account_id && p.2 != me.device_id)
            .map(|p| hex(&p.2))
            .filter(|d| {
                let key = format!("self/{d}");
                self.st.app.photo_sent.get(&key).copied().unwrap_or(0) < mine.seq
            })
            .collect();
        if due.is_empty() {
            return;
        }
        let Some(payload) = own_photo_payload(&me.account_id, mine) else {
            return;
        };
        for dev in due {
            if self.deliver_sibling(&dev, &payload, true) {
                self.st
                    .app
                    .photo_sent
                    .insert(format!("self/{dev}"), mine.seq);
            }
        }
    }

    /// Takes the photo one of our own devices holds. Newer wins. Two changes made apart can carry the same `seq`: then a
    /// removal wins over a picture, else the larger one, and the result moves one `seq` on so contacts take it too.
    pub(super) fn on_own_photo(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        let eligible = |d: &[u8; 16]| {
            (head.control.contains(d) || head.messaging.contains(d))
                && !head.quarantined.contains(d)
        };
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !eligible(sender)
            || !eligible(&me)
        {
            return None;
        }
        let seq = p.get(4).ok()?.u().ok().filter(|s| *s > 0)?;
        let theirs = match (p.opt(5), p.opt(6)) {
            (None, None) => ProfilePhoto {
                seq,
                ..Default::default()
            },
            (Some(t), Some(d)) => {
                let (t, d) = (t.t().ok()?, d.b().ok()?);
                if !valid_photo(t, d) {
                    return None;
                }
                ProfilePhoto {
                    seq,
                    media_type: Some(t.to_string()),
                    data: Some(hex(d)),
                }
            }
            _ => return None,
        };
        let mine = self.st.app.my_photo.clone().unwrap_or_default();
        let rank = |p: &ProfilePhoto| (p.data.is_none(), p.media_type.clone(), p.data.clone());
        let key = format!("self/{}", hex(sender));
        if seq > mine.seq {
            self.st.app.my_photo = Some(theirs);
            self.st.app.photo_sent.insert(key, seq);
        } else if seq == mine.seq {
            if rank(&theirs) == rank(&mine) {
                self.st.app.photo_sent.insert(key, seq);
            } else {
                let mut winner = if rank(&theirs) > rank(&mine) {
                    theirs
                } else {
                    mine
                };
                winner.seq = seq.saturating_add(1);
                self.st.app.my_photo = Some(winner);
            }
        }
        Some(())
    }

    /// Holds a contact's photo. A malformed payload is refused; a well-formed one that is not newer than what is held is
    /// consumed and ignored.
    pub(super) fn on_profile_photo(&mut self, conv: &str, p: &V) -> bool {
        let Ok(entries) = p.m() else {
            return false;
        };
        let keys: Vec<u64> = entries.iter().map(|(k, _)| *k).collect();
        let with_photo = match keys.as_slice() {
            [0, 1, 2] => false,
            [0, 1, 2, 3, 4] => true,
            _ => return false,
        };
        let (Ok(VERSION), Ok(seq)) = (p.get(1).and_then(V::u), p.get(2).and_then(V::u)) else {
            return false;
        };
        let photo = if with_photo {
            let (Ok(media_type), Ok(bytes)) = (p.get(3).and_then(V::t), p.get(4).and_then(V::b))
            else {
                return false;
            };
            if !valid_photo(media_type, bytes) {
                return false;
            }
            ProfilePhoto {
                seq,
                media_type: Some(media_type.to_string()),
                data: Some(hex(bytes)),
            }
        } else {
            ProfilePhoto {
                seq,
                media_type: None,
                data: None,
            }
        };
        if !self.st.app.relationships.contains_key(conv) {
            return true;
        }
        let held = self.st.app.peer_photos.get(conv).map_or(0, |h| h.seq);
        if seq > held {
            self.st.app.peer_photos.insert(conv.to_string(), photo);
        }
        true
    }
}

fn own_photo_payload(account: &[u8; 32], p: &ProfilePhoto) -> Option<Vec<u8>> {
    let mut fields = vec![
        (0, V::U(preferences::KIND_PREFERENCE)),
        (1, V::B(OWN_PHOTO_CODEC.to_vec())),
        (2, V::U(1)),
        (3, V::B(account.to_vec())),
        (4, V::U(p.seq)),
    ];
    if let (Some(media_type), Some(data)) = (&p.media_type, &p.data) {
        fields.push((5, V::T(media_type.clone())));
        fields.push((6, V::B(crypto::unhex(data).ok()?)));
    }
    Some(cbor::encode(&V::M(fields)))
}

/// The data URL of a held photo, for the client to show (`None` when there is none).
pub fn photo_data_url(p: &ProfilePhoto) -> Option<String> {
    let (Some(media_type), Some(data)) = (&p.media_type, &p.data) else {
        return None;
    };
    let bytes = crypto::unhex(data).ok()?;
    // Standard base64 with padding, as a data URL needs: the URL-safe alphabet with `+` and `/` put back.
    let mut b64: String = b64url(&bytes)
        .chars()
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            c => c,
        })
        .collect();
    while !b64.len().is_multiple_of(4) {
        b64.push('=');
    }
    Some(format!("data:{media_type};base64,{b64}"))
}

/// A short tag that changes whenever the photo changes, so a client can tell when to ask for it again.
pub fn photo_tag(p: &ProfilePhoto) -> Option<String> {
    p.data.as_ref().map(|_| p.seq.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn webp(len: usize) -> Vec<u8> {
        let mut b = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
        b.resize(len, 7);
        b
    }

    #[test]
    fn accepts_only_known_pictures_within_the_cap() {
        assert!(valid_photo("image/webp", &webp(1000)));
        assert!(!valid_photo("image/webp", &webp(MAX_PHOTO_BYTES + 1)));
        assert!(!valid_photo("image/gif", &webp(1000)));
        assert!(!valid_photo("image/jpeg", &webp(1000)));
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE0];
        jpeg.resize(64, 0);
        assert!(valid_photo("image/jpeg", &jpeg));
    }

    #[test]
    fn payload_round_trips_and_removal_has_no_picture() {
        let p = ProfilePhoto {
            seq: 3,
            media_type: Some("image/webp".into()),
            data: Some(hex(&webp(100))),
        };
        let v = cbor::decode(&photo_payload(&p).unwrap()).unwrap();
        assert_eq!(v.get(0).and_then(V::u).ok(), Some(KIND_PROFILE_PHOTO));
        assert_eq!(v.get(2).and_then(V::u).ok(), Some(3));
        assert_eq!(v.get(4).and_then(V::b).ok().map(<[u8]>::len), Some(100));
        assert!(
            photo_data_url(&p)
                .unwrap()
                .starts_with("data:image/webp;base64,UklGR")
        );
        let gone = ProfilePhoto {
            seq: 4,
            ..Default::default()
        };
        let v = cbor::decode(&photo_payload(&gone).unwrap()).unwrap();
        assert_eq!(v.m().unwrap().len(), 3);
        assert_eq!(photo_data_url(&gone), None);
        assert_eq!(photo_tag(&gone), None);
    }
}
