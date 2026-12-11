// SPDX-License-Identifier: MPL-2.0
//! Authenticated session reset and re-send for 1:1 sessions (ADR-0285; ADR-0120 K3, K4, K11 and P1).
//!
//! The device that cannot decrypt a contact's session envelope (the *reporter*) records the failure and sends one
//! signed `SessionReset` (object type 68) to the device that sent it, as the whole inner plaintext of an ordinary
//! sealed deposit: no session is needed, so the broken session cannot stop it. The *sender* verifies it against the
//! credential its pinned head commits to, re-sends the named copies (at most twice each) on a fresh session it starts
//! with the fetch capability the reset hands over, or marks them not delivered, and then answers in-session (kind 19).
//! A session is replaced only in answer to a reset, and the per-device floor never lets a lower 1:1 profile in.

use super::multi::Inner;
use super::*;
use crate::crypto::profile::{ConversationType, usable_generation};
use crate::crypto::sig::{ROLE_DEVICE, ds_sig, envelope, open_envelope, signature_entry};
use std::collections::BTreeSet;

/// Core-local in-session kind of the reset answer `{0: 19, 1: reset_id, 2: re-sent, 3: lost}` (section 4).
pub(super) const KIND_RESET_ANSWER: u64 = 19;
const OBJECT_TYPE: u64 = 68;
const LBL_RESET: &str = "OM-SESSION-RESET-SIG-v1";
/// Reasons (section 3).
pub(super) const NO_SESSION: u8 = 1;
pub(super) const UNKNOWN_PREKEY: u8 = 2;
pub(super) const UNDECRYPTABLE: u8 = 3;
pub(super) const BELOW_FLOOR: u8 = 4;
/// Section 8 bounds.
const MAX_WAITING: usize = 32;
const MAX_NAMED: usize = 8;
const MAX_SEEN: usize = 64;
const MAX_RESENDS: u8 = 2;
/// A copy record is useless once its bytes are gone, and the bytes are gone after `KEEP_S`; this bounds the count too.
const MAX_SENT: usize = 4096;
/// Section 5: event bytes are kept 14 days after the send (twice the 7-day wrapper lifetime).
const KEEP_S: u64 = 14 * 86_400;
/// Section 10: without an answer by the failure's wrapper expiry plus 7 days, the message counts as lost.
const ANSWER_GRACE_S: u64 = 7 * 86_400;
const MAX_SERVICE: usize = 192;

/// Is `inner` a signed `SessionReset` (a SignedEnvelope map `{1: body, 2: [sig]}` whose body starts `0: 68`)? An
/// ordinary session envelope is a CBOR array and the plain pre-bind and notice inners are maps starting `0:`, so the
/// forms never collide.
pub(super) fn is_reset_inner(inner: &[u8]) -> bool {
    if inner.len() < 4 || inner[0] != 0xA2 || inner[1] != 0x01 {
        return false;
    }
    cbor::decode(inner)
        .ok()
        .and_then(|v| cbor::decode(v.get(1).ok()?.b().ok()?).ok())
        .and_then(|b| b.get(0).ok()?.u().ok())
        == Some(OBJECT_TYPE)
}

/// The reason a session-layer failure is reported with, or `None` when it is not reported (section 2): a malformed
/// envelope, a binding failure, a replayed last-resort initiation and the rest are refused as before.
pub(super) fn reason_of(e: &crypto::Error) -> Option<u8> {
    use crypto::Error as E;
    match e {
        E::NoSession => Some(NO_SESSION),
        E::UnknownSignedPrekey | E::UnknownOrConsumedPqPrekey | E::UnknownOrConsumedEcPrekey => {
            Some(UNKNOWN_PREKEY)
        }
        E::DecryptFailed | E::SessionConflict | E::TooManySkipped | E::NoChain => {
            Some(UNDECRYPTABLE)
        }
        _ => None,
    }
}

/// Does the session envelope carry a PQXDH prefix (it starts a session)?
pub(super) fn envelope_initiates(env: &[u8]) -> bool {
    cbor::decode(env)
        .ok()
        .and_then(|v| v.a().ok().and_then(|a| a.get(1).map(|x| !x.is_null())))
        .unwrap_or(false)
}

fn answer_payload(reset_id: &[u8], resent: u32, lost: u32) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(KIND_RESET_ANSWER)),
        (1, V::B(reset_id.to_vec())),
        (2, V::U(u64::from(resent))),
        (3, V::U(u64::from(lost))),
    ]))
}

/// The fields of one `SessionReset` (section 3), all from the reporter's own records.
pub(super) struct ResetFields<'a> {
    pub to: [u8; 16],
    pub canon: [u8; 32],
    pub reset_id: [u8; 16],
    pub hashes: &'a [Vec<u8>],
    pub reason: u8,
    pub capability: &'a [u8],
    pub service: Option<&'a str>,
    pub floor: Option<u64>,
}

/// Encode and sign a `SessionReset` as device `d` (label `OM-SESSION-RESET-SIG-v1`, role device).
pub(super) fn sign_reset(
    d: &crate::crypto::store::Device,
    f: &ResetFields,
    rnd: [u8; 32],
) -> Vec<u8> {
    let me = d.device_id;
    let mut key_fetch = vec![(0, V::B(f.capability.to_vec()))];
    if let Some(s) = f.service {
        key_fetch.push((1, V::T(s.to_string())));
    }
    let mut fields = vec![
        (0, V::U(OBJECT_TYPE)),
        (1, V::U(1)),
        (2, V::B(me.to_vec())),
        (3, V::B(f.to.to_vec())),
        (4, V::B(f.canon.to_vec())),
        (5, V::B(f.reset_id.to_vec())),
        (6, V::A(f.hashes.iter().cloned().map(V::B).collect())),
        (7, V::U(u64::from(f.reason))),
        (8, V::M(key_fetch)),
    ];
    if let Some(fl) = f.floor {
        fields.push((9, V::U(fl.clamp(1, 65_535))));
    }
    let body = cbor::encode(&V::M(fields));
    let sig = d
        .signer
        .sign_with(&ds_sig(LBL_RESET, PROFILE_V1, ROLE_DEVICE, &me, &body), rnd);
    envelope(
        body,
        vec![signature_entry(&me, PROFILE_V1, ROLE_DEVICE, sig)],
    )
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    // ------------------------------------------------------------------------------------------------ bookkeeping

    /// Drop what has outlived its window: kept bytes after 14 days or once the message is deleted, copy records whose
    /// bytes are gone, and failures nobody answered in time (counted as lost).
    pub(super) fn prune_reset(&mut self, conv: &str) {
        let now = self.now_s();
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        let live: BTreeSet<&str> = r
            .messages
            .iter()
            .filter(|m| !m.deleted)
            .map(|m| m.id.as_str())
            .collect();
        r.reset
            .kept
            .retain(|id, k| k.until_s >= now && live.contains(id.as_str()));
        r.reset.sent.retain(|c| c.until_s >= now);
        let before = r.reset.waiting.len();
        r.reset.waiting.retain(|u| u.until_s >= now);
        let expired = before - r.reset.waiting.len();
        r.reset.lost = r
            .reset
            .lost
            .saturating_add(u32::try_from(expired).unwrap_or(u32::MAX));
    }

    /// Keep the canonical bytes of an outgoing event for re-send (section 5).
    pub(super) fn keep_for_resend(&mut self, conv: &str, msg_id: &str, event: &[u8]) {
        self.prune_reset(conv);
        let until_s = self.now_s().saturating_add(KEEP_S);
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.reset.kept.insert(
                msg_id.to_string(),
                KeptEvent {
                    event: hex(event),
                    until_s,
                },
            );
        }
    }

    /// Record that the copy of `msg_id` for device `dev` went out as session envelope `env` on the session with `ik`.
    /// A copy that is a re-send inherits the re-send count of the copies of the same message to the same device.
    pub(super) fn note_sent(
        &mut self,
        conv: &str,
        msg_id: &str,
        dev: &str,
        env: &[u8],
        ik: &[u8; 32],
    ) {
        let session = self
            .st
            .device
            .as_ref()
            .and_then(|d| d.session_id(ik))
            .map(|s| hex(&s))
            .unwrap_or_default();
        let until_s = self.now_s().saturating_add(KEEP_S);
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        let resends = r
            .reset
            .sent
            .iter()
            .filter(|c| c.message_id == msg_id && c.device_id == dev)
            .map(|c| c.resends)
            .max()
            .unwrap_or(0);
        r.reset.sent.push(SentCopy {
            hash: hex(&crypto::sha256(&[env])),
            message_id: msg_id.to_string(),
            device_id: dev.to_string(),
            session,
            resends,
            until_s,
        });
        if r.reset.sent.len() > MAX_SENT {
            let extra = r.reset.sent.len() - MAX_SENT;
            r.reset.sent.drain(..extra);
        }
    }

    /// The 1:1 floor for device `dev` of `account` (section 6): the highest generation accepted from it, and the
    /// account head's `minimum_crypto_profile`.
    fn floor_for(&self, rel: &Relationship, account: &[u8; 32], dev: &str) -> u64 {
        let recorded = rel.reset.floor.get(dev).copied().unwrap_or(0);
        let head = self
            .st
            .device
            .as_ref()
            .and_then(|d| d.peers.get(account))
            .and_then(|(_, p)| Acs::from_body(&p.acs_body).ok())
            .and_then(|a| usable_generation(a.min_profile, ConversationType::OneToOne))
            .unwrap_or(0);
        // A chat restored from a backup with this account keeps the floor its devices had (ADR-0289), so a
        // relationship started again by invitation cannot be offered a lower session than before.
        let acct = hex(account);
        let restored = self
            .st
            .app
            .restored
            .values()
            .filter(|c| c.peer_account_id == acct)
            .filter_map(|c| c.floor.get(dev).copied())
            .max()
            .unwrap_or(0);
        recorded.max(head).max(restored)
    }

    /// The generation of the only 1:1 profile this build speaks.
    fn current_generation() -> u64 {
        usable_generation(PROFILE_V1, ConversationType::OneToOne).unwrap_or(0)
    }

    /// Section 6: a new session from `dev` is admitted only at or above its floor. `Err(floor)` when it is not.
    pub(super) fn check_floor(
        &self,
        rel: &Relationship,
        account: &[u8; 32],
        dev: &str,
    ) -> Result<(), u64> {
        let floor = self.floor_for(rel, account, dev);
        if Self::current_generation() >= floor {
            Ok(())
        } else {
            Err(floor)
        }
    }

    /// A session with `dev` was used successfully: its floor rises to the session's generation, never down.
    pub(super) fn raise_floor(&mut self, conv: &str, dev: &str) {
        let g = Self::current_generation();
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            let f = r.reset.floor.entry(dev.to_string()).or_insert(0);
            *f = (*f).max(g);
        }
    }

    /// Do we hold an unanswered reset to `dev`? Only then may its new initiation replace our session (section 7).
    pub(super) fn reset_pending_for(rel: &Relationship, dev: &str) -> bool {
        rel.reset.waiting.iter().any(|u| u.device_id == dev)
    }

    // ------------------------------------------------------------------------------------------------ reporter

    /// A session envelope from device `sender` (of the peer's account, or ours when `sibling`) opened at the delivery
    /// layer and failed at the session layer with `reason`. Record it with the replay record and ask the sender to
    /// re-send (section 2). The wrapper is handled, not an integrity failure.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn on_undecryptable(
        &mut self,
        conv: &str,
        env_hash: &str,
        sender: [u8; 16],
        sibling: bool,
        reason: u8,
        floor: Option<u64>,
        wrapper_exp: u64,
    ) -> Inner {
        self.prune_reset(conv);
        let dev = hex(&sender);
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return Inner::Rejected;
        };
        if r.reset.waiting.iter().any(|u| u.hash == env_hash) {
            return Inner::Accepted; // the same envelope again: recognised by its hash, adds nothing
        }
        r.reset.waiting.push(Undecryptable {
            hash: env_hash.to_string(),
            device_id: dev.clone(),
            reason,
            until_s: wrapper_exp.saturating_add(ANSWER_GRACE_S),
            reset_id: None,
        });
        if r.reset.waiting.len() > MAX_WAITING {
            let extra = r.reset.waiting.len() - MAX_WAITING;
            r.reset.waiting.drain(..extra);
            r.reset.lost = r
                .reset
                .lost
                .saturating_add(u32::try_from(extra).unwrap_or(u32::MAX));
        }
        self.send_reset(conv, &dev, sibling, reason, floor);
        Inner::Accepted
    }

    /// The capability with which the contact fetches our bundle: granted once per relationship at our own Home and
    /// reused (section 3).
    fn reset_fetch(&mut self, conv: &str) -> Option<ResetFetch> {
        let rel = self.st.app.relationships.get(conv)?;
        if let Some(f) = &rel.reset.fetch {
            return Some(f.clone());
        }
        let service = rel
            .my_relays
            .primary()
            .map(|e| e.relay_uri.clone())
            .filter(|s| !s.is_empty() && s.len() <= MAX_SERVICE);
        let device_id = self.st.device.as_ref()?.device_id.to_vec();
        let cap = arr32(self.rng);
        let fetch = ResetFetch {
            capability: hex(&cap),
            service,
        };
        self.enqueue(
            NetCall::GrantKeyFetch {
                device_id,
                capability: cap.to_vec(),
            },
            Purpose::GrantKeyFetch {
                conversation_id: conv.to_string(),
            },
        );
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.reset.fetch = Some(fetch.clone());
        }
        Some(fetch)
    }

    /// Sign a `SessionReset` naming every failure from `dev` still waiting (up to 8, newest) and deposit it on that
    /// device's route. Amplification is at most one: this runs once per newly recorded failure.
    fn send_reset(&mut self, conv: &str, dev: &str, sibling: bool, reason: u8, floor: Option<u64>) {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        let Some(canon) = rel.canon_id.as_deref().and_then(|c| h32(c).ok()) else {
            return;
        };
        let Ok(to) = h16(dev) else {
            return;
        };
        let mut named: Vec<String> = rel
            .reset
            .waiting
            .iter()
            .filter(|u| u.device_id == dev)
            .map(|u| u.hash.clone())
            .collect();
        if named.len() > MAX_NAMED {
            named.drain(..named.len() - MAX_NAMED);
        }
        let reset_id: [u8; 16] = arr32(self.rng)[..16].try_into().unwrap_or([0; 16]);
        let Some(fetch) = self.reset_fetch(conv) else {
            return;
        };
        let Some(d) = self.st.device.as_ref() else {
            return;
        };
        let hashes: Vec<Vec<u8>> = named.iter().filter_map(|h| unhex(h).ok()).collect();
        let cap = unhex(&fetch.capability).unwrap_or_default();
        let signed = sign_reset(
            d,
            &ResetFields {
                to,
                canon,
                reset_id,
                hashes: &hashes,
                reason,
                capability: &cap,
                service: fetch.service.as_deref(),
                floor,
            },
            arr32(self.rng),
        );
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            for u in r
                .reset
                .waiting
                .iter_mut()
                .filter(|u| named.contains(&u.hash))
            {
                u.reset_id = Some(hex(&reset_id));
            }
        }
        if !self.ensure_dev(conv, dev, sibling) {
            return;
        }
        self.with_dev(conv, dev, |tx| tx.deposit_plain(conv, &signed));
    }

    /// In the view of one device: seal `inner` (not a session envelope) to its route.
    fn deposit_plain(&mut self, conv: &str, inner: &[u8]) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        let Ok((pd, route)) = self.peer_target(&rel) else {
            return false;
        };
        let Ok(wrapper) = self.seal_to(&pd, &route, inner) else {
            return false;
        };
        let device = rel.multi.in_view.then(|| rel.peer_device_id.clone());
        self.enqueue_sealed_for(
            conv,
            device.as_deref(),
            &route,
            wrapper,
            inner,
            Purpose::DepositReset {
                conversation_id: conv.to_string(),
            },
        );
        true
    }

    /// The sender answered a reset (kind 19): the failures it named are settled; the ones it could not re-send count
    /// as lost (bounded by how many it named).
    pub(super) fn on_reset_answer(&mut self, conv: &str, sender: [u8; 16], p: &V) -> bool {
        let Some(id) = p
            .get(1)
            .ok()
            .and_then(|x| x.b().ok())
            .filter(|b| b.len() == 16)
        else {
            return false;
        };
        let lost = p.get(3).ok().and_then(|x| x.u().ok()).unwrap_or(0);
        let (id, dev) = (hex(id), hex(&sender));
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            let before = r.reset.waiting.len();
            r.reset
                .waiting
                .retain(|u| !(u.device_id == dev && u.reset_id.as_deref() == Some(id.as_str())));
            let cleared = (before - r.reset.waiting.len()) as u64;
            r.reset.lost = r
                .reset
                .lost
                .saturating_add(u32::try_from(lost.min(cleared)).unwrap_or(0));
        }
        true
    }

    // ------------------------------------------------------------------------------------------------ sender

    /// A `SessionReset` arrived as the inner plaintext (section 4). Verified against the reporter's credential in the
    /// head we hold; anything that does not verify, or names another device, relationship or an old reset, is dropped.
    pub(super) fn on_session_reset(&mut self, conv: &str, rel: &Relationship, env: &[u8]) -> Inner {
        if rel.state != RelState::Active || rel.blocked || !self.relink_is_current(rel) {
            return Inner::Rejected;
        }
        if registry().check("SessionReset", env, false).is_err() {
            return Inner::Rejected;
        }
        let Some(body) = cbor::decode(env)
            .ok()
            .and_then(|v| v.get(1).ok()?.b().ok().map(<[u8]>::to_vec))
        else {
            return Inner::Rejected;
        };
        let Ok(b) = cbor::decode(&body) else {
            return Inner::Rejected;
        };
        let field16 = |k| -> Option<[u8; 16]> { b.get(k).ok()?.b().ok()?.try_into().ok() };
        let (Some(reporter), Some(to), Some(reset_id)) = (field16(2), field16(3), field16(5))
        else {
            return Inner::Rejected;
        };
        let Some(d) = self.st.device.as_ref() else {
            return Inner::Rejected;
        };
        let (mine, me) = (d.account_id, d.device_id);
        let Ok(peer) = h32(&rel.peer_account_id) else {
            return Inner::Rejected;
        };
        // K9/K12: the reporter is an active device of the contact's account, or another device of ours.
        let Some(&(ik, account, _, _)) = d
            .peer_devices
            .iter()
            .find(|p| p.2 == reporter && p.3 && (p.1 == peer || p.1 == mine) && p.2 != me)
        else {
            return Inner::Rejected;
        };
        let sibling = account == mine && account != peer;
        let Some(pk) = d.peers.get(&account).and_then(|(_, p)| {
            p.credential_bodies
                .iter()
                .filter_map(|c| binding::Credential::from_body(c).ok())
                .find(|c| c.device_id == reporter)
                .map(|c| c.signing_pk)
        }) else {
            return Inner::Rejected;
        };
        if open_envelope(env, LBL_RESET, PROFILE_V1, ROLE_DEVICE, &reporter, &pk).is_err() {
            return Inner::Rejected;
        }
        let canon = rel.canon_id.as_deref().and_then(|c| h32(c).ok());
        let conv_ok = b
            .get(4)
            .ok()
            .and_then(|x| x.b().ok())
            .is_some_and(|c| Some(c) == canon.as_ref().map(|c| c.as_slice()));
        if to != me || !conv_ok {
            return Inner::Rejected;
        }
        let rid = hex(&reset_id);
        if rel.reset.seen.contains(&rid) {
            return Inner::Accepted; // a repeated reset adds nothing
        }
        let reason = b.get(7).ok().and_then(|x| x.u().ok()).unwrap_or(0);
        let hashes: Vec<String> = b
            .get(6)
            .ok()
            .and_then(|x| x.a().ok())
            .map(|a| a.iter().filter_map(|h| h.b().ok().map(hex)).collect())
            .unwrap_or_default();
        let fetch = b.get(8).ok().and_then(|f| {
            let cap = f.get(0).ok()?.b().ok()?.to_vec();
            let service = f.get(1).ok().and_then(|s| s.t().ok().map(str::to_string));
            Some((cap, service))
        });
        let dev = hex(&reporter);
        if !self.ensure_dev(conv, &dev, sibling) {
            return Inner::Rejected;
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.reset.seen.push(rid);
            if r.reset.seen.len() > MAX_SEEN {
                r.reset.seen.remove(0);
            }
            if let Some((cap, service)) = fetch {
                if r.peer_device_id == dev && !sibling {
                    r.multi.primary_fetch_cap = hex(&cap);
                    r.multi.primary_fetch_service = service;
                } else if let Some(pd) = r
                    .multi
                    .extra
                    .get_mut(&dev)
                    .or(r.multi.siblings.get_mut(&dev))
                {
                    pd.fetch_cap = hex(&cap);
                    pd.fetch_service = service;
                }
            }
        }
        self.handle_reset(conv, &dev, ik, sibling, &reset_id, reason, &hashes);
        Inner::Accepted
    }

    /// Re-send, or mark not delivered, every copy the reset names (section 4).
    #[allow(clippy::too_many_arguments)]
    fn handle_reset(
        &mut self,
        conv: &str,
        dev: &str,
        ik: [u8; 32],
        sibling: bool,
        reset_id: &[u8; 16],
        reason: u64,
        hashes: &[String],
    ) {
        self.prune_reset(conv);
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let current = self
            .st
            .device
            .as_ref()
            .and_then(|d| d.session_id(&ik))
            .map(|s| hex(&s));
        let (mut resent, mut lost, mut fresh) = (0u32, 0u32, false);
        let mut work = vec![];
        let mut gone = vec![];
        for h in hashes {
            let Some(c) = rel
                .reset
                .sent
                .iter()
                .find(|c| &c.hash == h && c.device_id == dev)
            else {
                if let Some(r) = self.st.app.relationships.get_mut(conv) {
                    r.reset.unmatched = r.reset.unmatched.saturating_add(1);
                }
                continue;
            };
            if work
                .iter()
                .any(|(m, ..): &(String, String, Vec<u8>)| *m == c.message_id)
            {
                continue; // two named copies of one message: one re-send
            }
            let msg = rel.messages.iter().find(|m| m.id == c.message_id);
            let bytes = rel
                .reset
                .kept
                .get(&c.message_id)
                .and_then(|k| unhex(&k.event).ok());
            match (msg, bytes) {
                (Some(m), Some(ev))
                    if reason != u64::from(BELOW_FLOOR)
                        && !m.deleted
                        && c.resends < MAX_RESENDS =>
                {
                    fresh |= current.as_deref() == Some(c.session.as_str());
                    work.push((m.id.clone(), m.operation_id.clone().unwrap_or_default(), ev));
                    resent += 1;
                }
                (m, _) => {
                    lost += 1;
                    if let Some(m) = m
                        && !sibling
                        && m.delivery != DeliveryState::Delivered
                    {
                        gone.push(m.id.clone());
                    }
                }
            }
        }
        let rejected = if reason == u64::from(BELOW_FLOOR) {
            RejectReason::Unsupported
        } else {
            RejectReason::Unavailable
        };
        for mid in gone {
            self.set_delivery(conv, &mid, DeliveryState::Rejected { reason: rejected });
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            for c in r
                .reset
                .sent
                .iter_mut()
                .filter(|c| c.device_id == dev && work.iter().any(|(m, ..)| *m == c.message_id))
            {
                c.resends = c.resends.saturating_add(1);
            }
        }
        if reason == u64::from(BELOW_FLOOR) {
            // Section 6: the reporter refuses any session below its floor, and an answer would go on exactly such a
            // session, be refused and be reported again, without end. So none is sent: the named copies are already
            // marked not delivered, which is the whole answer, and nothing is retried lower (ADR-0289 section 4).
            return;
        }
        let answer = answer_payload(reset_id, resent, lost);
        if !fresh {
            // The current session still works for the reporter: re-send on it now and answer on it.
            let primary = rel.peer_device_id == dev && !sibling;
            for (mid, op, ev) in &work {
                if primary {
                    let _ = self.resend_primary(conv, mid, op, ev);
                } else if let Ok((state, _)) = self.fan_copy(conv, dev, mid, op, ev) {
                    self.set_fan(conv, mid, dev, state, state == FanState::Waiting);
                }
            }
            let sent = self
                .with_dev(conv, dev, |tx| {
                    tx.send_control(
                        conv,
                        &answer,
                        Purpose::DepositReset {
                            conversation_id: conv.to_string(),
                        },
                    )
                })
                .unwrap_or(false);
            if !sent {
                self.owe_answer(conv, dev, reset_id, resent, lost);
            }
            return;
        }
        // The copies went out on our current session, which the reporter cannot read: drop it, fetch the reporter's
        // bundle with the capability it handed over, and let every named copy wait for the fresh session.
        if let Some(d) = self.st.device.as_mut() {
            d.drop_session(&ik);
        }
        let primary = rel.peer_device_id == dev && !sibling;
        for (mid, ..) in &work {
            self.st.app.outbox.retain(|e| match &e.purpose {
                Purpose::DepositFan {
                    message_id,
                    device_id,
                    ..
                } => !(message_id == mid && device_id == dev),
                Purpose::DepositMessage { message_id, .. } => !(primary && message_id == mid),
                _ => true,
            });
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            for (mid, _, ev) in &work {
                if let Some(m) = r.messages.iter_mut().find(|m| &m.id == mid) {
                    if primary {
                        m.envelope = None;
                    }
                    match m.fan.iter_mut().find(|f| f.device_id == dev) {
                        Some(f) => {
                            f.state = FanState::Waiting;
                            f.event = Some(hex(ev));
                        }
                        None => m.fan.push(Fan {
                            device_id: dev.to_string(),
                            sibling,
                            state: FanState::Waiting,
                            event: Some(hex(ev)),
                        }),
                    }
                }
            }
            r.multi.waiting = true;
        }
        self.owe_answer(conv, dev, reset_id, resent, lost);
        self.want_session(conv, dev);
    }

    fn owe_answer(&mut self, conv: &str, dev: &str, reset_id: &[u8; 16], resent: u32, lost: u32) {
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.reset
                .owed
                .retain(|o| o.device_id != dev || o.reset_id != hex(reset_id));
            r.reset.owed.push(OwedAnswer {
                device_id: dev.to_string(),
                reset_id: hex(reset_id),
                resent,
                lost,
            });
            if r.reset.owed.len() > MAX_SEEN {
                r.reset.owed.remove(0);
            }
        }
    }

    /// A session with `dev` exists again: send the answers owed to it, after the copies that waited for that session.
    pub(super) fn pay_reset_answers(&mut self, conv: &str, dev: &str) {
        let Some(owed) = self.st.app.relationships.get(conv).map(|r| {
            r.reset
                .owed
                .iter()
                .filter(|o| o.device_id == dev)
                .cloned()
                .collect::<Vec<_>>()
        }) else {
            return;
        };
        for o in owed {
            let Ok(id) = h16(&o.reset_id) else {
                continue;
            };
            let payload = answer_payload(&id, o.resent, o.lost);
            let sent = self
                .with_dev(conv, dev, |tx| {
                    tx.send_control(
                        conv,
                        &payload,
                        Purpose::DepositReset {
                            conversation_id: conv.to_string(),
                        },
                    )
                })
                .unwrap_or(false);
            if sent && let Some(r) = self.st.app.relationships.get_mut(conv) {
                r.reset
                    .owed
                    .retain(|x| !(x.device_id == dev && x.reset_id == o.reset_id));
            }
        }
    }

    /// TEST ONLY (`test-loopback`): replace the device's 1:1 session states (see `Core::debug_set_sessions`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_set_sessions(
        &mut self,
        sessions: std::collections::BTreeMap<Vec<u8>, crate::crypto::store::Session>,
    ) -> Result<(), CoreError> {
        self.device()?.sessions = sessions;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;

    /// The largest reset this build can send (8 names, the longest service, a floor) is a valid `SessionReset`,
    /// verifies, fits `max_bytes` (4092) and is recognised as a reset and as nothing else.
    #[test]
    fn the_largest_reset_fits_and_verifies() {
        let mut rng = InsecureTestRng::from_label(b"reset-size");
        let d = crate::crypto::store::Device::new(&mut rng);
        let hashes: Vec<Vec<u8>> = (0..MAX_NAMED as u8).map(|i| vec![i; 32]).collect();
        let service = format!("https://{}", "h".repeat(MAX_SERVICE - 8));
        let bytes = sign_reset(
            &d,
            &ResetFields {
                to: [7; 16],
                canon: [9; 32],
                reset_id: [1; 16],
                hashes: &hashes,
                reason: BELOW_FLOOR,
                capability: &[3; 32],
                service: Some(&service),
                floor: Some(u64::MAX),
            },
            [5; 32],
        );
        assert!(bytes.len() <= 4092, "{} bytes", bytes.len());
        registry().check("SessionReset", &bytes, false).unwrap();
        let pk = d.credential().signing_pk;
        open_envelope(
            &bytes,
            LBL_RESET,
            PROFILE_V1,
            ROLE_DEVICE,
            &d.device_id,
            &pk,
        )
        .unwrap();
        assert!(is_reset_inner(&bytes));
        assert!(!super::super::recovery_peer::is_notice_inner(&bytes));
        // A signature under another label does not verify.
        assert!(
            open_envelope(
                &bytes,
                "OM-OTHER-SIG-v1",
                PROFILE_V1,
                ROLE_DEVICE,
                &d.device_id,
                &pk
            )
            .is_err()
        );
    }

    #[test]
    fn only_session_failures_are_reported() {
        use crypto::Error as E;
        assert_eq!(reason_of(&E::NoSession), Some(NO_SESSION));
        assert_eq!(reason_of(&E::UnknownSignedPrekey), Some(UNKNOWN_PREKEY));
        assert_eq!(reason_of(&E::DecryptFailed), Some(UNDECRYPTABLE));
        assert_eq!(reason_of(&E::SessionConflict), Some(UNDECRYPTABLE));
        for e in [
            E::BadSignature,
            E::Decode("x"),
            E::ReplayedLastResortHandshake,
        ] {
            assert_eq!(reason_of(&e), None);
        }
    }
}
