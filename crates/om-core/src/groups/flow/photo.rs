//! ADR-0437: an optional group photo. The group profile (frozen, `avatar_ref`) names the photo by the SHA-256 of its
//! bytes. The bytes travel inside the group's own encryption as a Core-local application payload, never as a stored
//! object: `{0: 28, 1: 1, 2: media_type, 3: bytes}`. A build that does not know it drops it and keeps initials.
//!
//! A receiver keeps a picture only when its hash is the one the group's state names, so who sent it gives no power:
//! only a committed `control.profile.set`, under `room.manage_profile`, chooses the photo.
//!
//! ADR-0457: a device that misses the picture the group names asks one member's device at a time, `{0: 31, 1: 1,
//! 2: reference}`, and whoever holds it answers with the picture.

use super::*;
use crate::crypto::cbor::{self, V};
use crate::groups::GroupRec;
use crate::state::ProfilePhoto;

/// Kind of the in-group payload (beside the 1:1 lane kinds, so no number is used twice).
const KIND_GROUP_PHOTO: u64 = 28;
const KIND_GROUP_PHOTO_ASK: u64 = 31;
const VERSION: u64 = 1;
/// The picture normally follows its change at once, so asking waits this long first.
const ASK_AFTER_MS: u64 = 10 * 60 * 1000;
/// Between the first [`FAST_ASKS`] asks, and between the later ones.
const ASK_AGAIN_MS: u64 = 60 * 60 * 1000;
const ASK_LATER_MS: u64 = 24 * 60 * 60 * 1000;
const FAST_ASKS: u32 = 3;
/// One device is answered at most this often.
const ANSWER_EVERY_MS: u64 = 60 * 60 * 1000;
const REF_PREFIX: &str = "om:photo:sha256:";
/// Pictures held per group: the one shown, and those a queued change still needs.
const MAX_HELD: usize = 3;

/// A picture this device misses, and when it next asks for it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoAsk {
    reference: String,
    next_ms: u64,
    tries: u32,
}

pub(super) fn photo_ref(bytes: &[u8]) -> String {
    format!("{REF_PREFIX}{}", h(&crate::crypto::sha256(&[bytes])))
}

pub(super) fn is_group_photo(plain: &[u8]) -> bool {
    plain.first() != Some(&b'{')
        && cbor::decode(plain).ok().is_some_and(|v| {
            matches!(
                v.get(0).and_then(V::u),
                Ok(KIND_GROUP_PHOTO | KIND_GROUP_PHOTO_ASK)
            )
        })
}

/// The reference an ask names.
fn read_ask(plain: &[u8]) -> Option<String> {
    let p = cbor::decode(plain).ok()?;
    let keys: Vec<u64> = p.m().ok()?.iter().map(|(k, _)| *k).collect();
    if keys != [0, 1, 2]
        || p.get(0).and_then(V::u).ok() != Some(KIND_GROUP_PHOTO_ASK)
        || p.get(1).and_then(V::u).ok() != Some(VERSION)
    {
        return None;
    }
    p.get(2).and_then(V::t).ok().map(str::to_string)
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
    /// own change of photo, after it let someone in and when a device asks for it.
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
        let Some((epoch, ct)) = self.group_photo_frame(ctx, conv, &plain, to, rep) else {
            return;
        };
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

    /// Encrypt one of this module's payloads in the group and address it to these devices (hex ids): the epoch and
    /// the ciphertext, or `None` when nothing was queued.
    fn group_photo_frame(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        plain: &[u8],
        to: &[String],
        rep: &mut GroupReply,
    ) -> Option<(u64, Vec<u8>)> {
        if self.group_leaving.contains(&h(conv)) || self.group_has_revoked_leaf(conv) {
            return None;
        }
        let mut dir = self.group_dir(conv);
        let mine = h(ctx.engine.device_id());
        dir.retain(|d, _| *d != mine && to.contains(d));
        if dir.is_empty() {
            return None;
        }
        let gid = self.group_mls_id(conv).ok()?;
        let (Ok(ct), Ok(epoch)) = (
            ctx.engine.encrypt_application(env!(ctx), &gid, plain),
            ctx.engine.epoch(&gid),
        ) else {
            return None;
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
        Some((epoch, ct))
    }

    /// The reference of the picture a group names and this device does not hold (ADR-0457).
    fn group_photo_missing<'a>(&self, conv: &str, g: &'a GroupRec) -> Option<&'a str> {
        let named = g.photo.as_deref()?;
        let held = (self.group_photos.get(conv)).is_some_and(|v| v.iter().any(|(r, _)| r == named));
        (!held && !self.group_leaving.contains(conv)).then_some(named)
    }

    /// Whether a missing picture is newly noticed, or it is time to ask for one.
    pub(in crate::groups) fn group_photo_asks_due(&self, now_ms: u64) -> bool {
        self.groups.iter().any(|(conv, g)| {
            self.group_photo_missing(conv, g).is_some_and(|named| {
                (self.group_photo_asks.get(conv))
                    .is_none_or(|a| a.reference != named || a.next_ms <= now_ms)
            })
        })
    }

    /// Note each newly missing picture, and ask one member's device for each that is due: the next one each time, so
    /// that a device that lacks it, is away or runs an older app does not end the asking.
    pub(in crate::groups) fn group_photo_asks_step(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        rep: &mut GroupReply,
    ) {
        let now = ctx.now_ms;
        let missing: Vec<(String, String)> = (self.groups.iter())
            .filter_map(|(c, g)| Some((c.clone(), self.group_photo_missing(c, g)?.to_string())))
            .collect();
        for (conv, reference) in missing {
            let known = self.group_photo_asks.get(&conv);
            let Some(ask) = known.filter(|a| a.reference == reference).cloned() else {
                let ask = PhotoAsk {
                    reference,
                    next_ms: now.saturating_add(ASK_AFTER_MS),
                    tries: 0,
                };
                self.group_photo_asks.insert(conv, ask);
                continue;
            };
            if ask.next_ms > now {
                continue;
            }
            let Ok(id) = un(&conv) else {
                continue;
            };
            let mine = h(ctx.engine.device_id());
            let others: Vec<String> = (self.group_dir(&id).into_keys())
                .filter(|d| *d != mine)
                .collect();
            let mut tries = ask.tries;
            if !others.is_empty() && !self.group_busy(&conv) && !self.group_behind(&id) {
                let to = [others[tries as usize % others.len()].clone()];
                let plain = cbor::encode(&V::M(vec![
                    (0, V::U(KIND_GROUP_PHOTO_ASK)),
                    (1, V::U(VERSION)),
                    (2, V::T(ask.reference.clone())),
                ]));
                if self.group_photo_frame(ctx, &id, &plain, &to, rep).is_some() {
                    tries = tries.saturating_add(1);
                }
            }
            let wait = if tries < FAST_ASKS {
                ASK_AGAIN_MS
            } else {
                ASK_LATER_MS
            };
            self.group_photo_asks.insert(
                conv,
                PhotoAsk {
                    next_ms: now.saturating_add(wait),
                    tries,
                    ..ask
                },
            );
        }
    }

    /// A picture, or an ask for one, from a device of the group. A picture is kept only when the group's state names
    /// exactly it; an ask is answered only for the picture the group shows, and not too often.
    pub(super) fn group_photo_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender: &[u8],
        plain: &[u8],
        rep: &mut GroupReply,
    ) {
        let named = self
            .group_state(conv)
            .ok()
            .and_then(|g| g.profile.avatar_ref);
        if let Some(wanted) = read_ask(plain) {
            let now = ctx.now_ms;
            self.group_photo_answered
                .retain(|_, at| at.saturating_add(ANSWER_EVERY_MS) > now);
            let who = format!("{}/{}", h(conv), h(sender));
            if named.as_ref() == Some(&wanted)
                && self.group_photo(conv).is_some()
                && !self.group_photo_answered.contains_key(&who)
            {
                self.group_photo_answered.insert(who, now);
                self.group_photo_send(ctx, conv, &[h(sender)], rep);
            }
            return;
        }
        match read(plain) {
            Some((reference, photo)) if named.as_ref() == Some(&reference) => {
                self.group_photo_hold(conv, reference, photo);
                self.group_photo_asks.remove(&h(conv));
            }
            _ => rep.events.push(GroupEvent::Dropped("unsupported_event")),
        }
    }
}
