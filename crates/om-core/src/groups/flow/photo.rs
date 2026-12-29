//! ADR-0437: an optional group photo. The group profile (frozen, `avatar_ref`) names the photo by the SHA-256 of its
//! bytes. The bytes travel inside the group's own encryption as a Core-local application payload, never as a stored
//! object: `{0: 28, 1: 1, 2: media_type, 3: bytes}`. A build that does not know it drops it and keeps initials.
//!
//! A receiver keeps a picture only when its hash is the one the group's state names, so who sent it gives no power:
//! only a committed `control.profile.set`, under `room.manage_profile`, chooses the photo.

use super::*;
use crate::crypto::cbor::{self, V};
use crate::state::ProfilePhoto;

/// Kind of the in-group payload (beside the 1:1 lane kinds, so no number is used twice).
const KIND_GROUP_PHOTO: u64 = 28;
const VERSION: u64 = 1;
const REF_PREFIX: &str = "om:photo:sha256:";
/// Pictures held per group: the one shown, and those a queued change still needs.
const MAX_HELD: usize = 3;

pub(super) fn photo_ref(bytes: &[u8]) -> String {
    format!("{REF_PREFIX}{}", h(&crate::crypto::sha256(&[bytes])))
}

pub(super) fn is_group_photo(plain: &[u8]) -> bool {
    plain.first() != Some(&b'{')
        && cbor::decode(plain)
            .ok()
            .is_some_and(|v| v.get(0).and_then(V::u).ok() == Some(KIND_GROUP_PHOTO))
}

fn payload(p: &ProfilePhoto) -> Option<Vec<u8>> {
    let (Some(media_type), Some(data)) = (&p.media_type, &p.data) else {
        return None;
    };
    Some(cbor::encode(&V::M(vec![
        (0, V::U(KIND_GROUP_PHOTO)),
        (1, V::U(VERSION)),
        (2, V::T(media_type.clone())),
        (3, V::B(un(data).ok()?)),
    ])))
}

/// The accepted picture of a payload and the reference it answers to; `None` for anything else.
fn read(plain: &[u8]) -> Option<(String, ProfilePhoto)> {
    let p = cbor::decode(plain).ok()?;
    let keys: Vec<u64> = p.m().ok()?.iter().map(|(k, _)| *k).collect();
    if keys != [0, 1, 2, 3] || p.get(1).and_then(V::u).ok() != Some(VERSION) {
        return None;
    }
    let (media_type, bytes) = (p.get(2).and_then(V::t).ok()?, p.get(3).and_then(V::b).ok()?);
    crate::flows::photo::valid_photo(media_type, bytes).then(|| {
        (
            photo_ref(bytes),
            ProfilePhoto {
                seq: 1,
                media_type: Some(media_type.to_string()),
                data: Some(h(bytes)),
            },
        )
    })
}

impl AppState {
    /// The photo the group shows now, where this device holds it, with its reference.
    pub(crate) fn group_photo(&self, conv: &[u8]) -> Option<(String, &ProfilePhoto)> {
        let named = self.group_state(conv).ok()?.profile.avatar_ref?;
        let (reference, photo) = self
            .group_photos
            .get(&h(conv))?
            .iter()
            .find(|(r, _)| *r == named)?;
        Some((reference.clone(), photo))
    }

    /// A short tag that changes with the picture, so a client can tell when to ask for it again.
    pub(super) fn group_photo_tag(&self, conv: &[u8]) -> Option<String> {
        let (reference, _) = self.group_photo(conv)?;
        reference
            .strip_prefix(REF_PREFIX)
            .and_then(|x| x.get(..16))
            .map(str::to_string)
    }

    pub(super) fn group_photo_hold(&mut self, conv: &[u8], reference: String, photo: ProfilePhoto) {
        let shown = self
            .group_state(conv)
            .ok()
            .and_then(|g| g.profile.avatar_ref);
        let held = self.group_photos.entry(h(conv)).or_default();
        held.retain(|(r, _)| *r != reference);
        held.push((reference, photo));
        while held.len() > MAX_HELD {
            let Some(at) = held.iter().position(|(r, _)| shown.as_ref() != Some(r)) else {
                break;
            };
            held.remove(at);
        }
    }

    /// Say the photo the group shows to these devices (hex ids), where this device holds it. Used after this device's
    /// own change of photo and after it let someone in. A device that misses it shows initials.
    pub(super) fn group_photo_send(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        to: &[String],
        rep: &mut GroupReply,
    ) {
        let Some(plain) = self.group_photo(conv).and_then(|(_, p)| payload(p)) else {
            return;
        };
        if self.group_leaving.contains(&h(conv)) || self.group_has_revoked_leaf(conv) {
            return;
        }
        let mut dir = self.group_dir(conv);
        let mine = h(ctx.engine.device_id());
        dir.retain(|d, _| *d != mine && to.contains(d));
        if dir.is_empty() {
            return;
        }
        let Ok(gid) = self.group_mls_id(conv) else {
            return;
        };
        let (Ok(ct), Ok(epoch)) = (
            ctx.engine.encrypt_application(env!(ctx), &gid, &plain),
            ctx.engine.epoch(&gid),
        ) else {
            return;
        };
        self.group_crypto_save(&*ctx.engine);
        let wire = std::sync::Arc::new(GroupWire::App {
            conversation_id: h(conv),
            ciphertext: h(&ct),
        });
        for (d, r) in dir {
            let (Ok(account), Ok(device)) = (un(&r.account), un(&d)) else {
                continue;
            };
            rep.out.push(Outbound {
                to: Target::Device { account, device },
                wire: wire.clone(),
            });
        }
        // Kept while queued, so an epoch move before it leaves encrypts it again.
        self.group_carriage.app_resend.insert(
            super::super::carriage::app_key(&h(&ct)),
            super::super::carriage::AppResend {
                conversation_id: h(conv),
                epoch,
                plain: h(&plain).into(),
                was: vec![],
            },
        );
    }

    /// A picture from inside the group: kept only when the group's state names exactly it.
    pub(super) fn group_photo_in(&mut self, conv: &[u8], plain: &[u8], rep: &mut GroupReply) {
        let named = self
            .group_state(conv)
            .ok()
            .and_then(|g| g.profile.avatar_ref);
        match read(plain) {
            Some((reference, photo)) if named.as_ref() == Some(&reference) => {
                self.group_photo_hold(conv, reference, photo);
            }
            _ => rep.events.push(GroupEvent::Dropped("unsupported_event")),
        }
    }
}
