// SPDX-License-Identifier: MPL-2.0
//! ADR-0401: sharing a contact (CONTACT_SHARING; ADR-0033). Off by default. A person who turns it on publishes one
//! reusable, rotating introduction record at their own Home (the same kind a published address uses) and hands each
//! contact a `ContactCapsule` signed by that record's intro identity. A contact may pass the capsule to someone else,
//! who checks the signature and, only on their own press, sends an ordinary message request. The person sharing is no
//! authority and gains no capability. Turning sharing off closes the record, so every capsule stops working at once.
//!
//! Payload to a contact, a Core-local in-session payload (kind 25): `{0: 25, 1: 1, 2: seq, ? 3: capsule}`; no capsule
//! means sharing was turned off. A client that does not know kind 25 ignores it.
use super::*;
use crate::api::{ContactCardState, ContactCardView, TimelineItem};
use crate::crypto::binding::{Acs, Credential};
use crate::crypto::sig::{self, ds_hash};
use crate::present::MAX_CONTACT_BYTES;

pub(super) const KIND_CONTACT_CARD: u64 = 25;
const VERSION: u64 = 1;
/// Capsule digests remembered as our own: a card shared shortly before a renewal still names its sharer.
const OWN_DIGESTS: usize = 4;
/// Used introductions remembered, so one signed note labels one request (ADR-0435).
const REFERRALS_SEEN: usize = 256;
/// Not a wire registry label: what `relationship_context` is derived with (ADR-0435).
const CONTEXT_LABEL: &str = "om-core:referral-context/v0";
/// Contacts handed the current card per transaction.
const PER_PASS: usize = 8;

/// A `ContactCapsule` whose two signatures and shape verified. Its name is what its subject calls themselves.
pub(crate) struct Capsule {
    pub share_id: [u8; 16],
    pub intro_pk: Vec<u8>,
    pub name: String,
    pub service: String,
    pub expires_at_s: u64,
    /// `ReferralAttestation.capsule_digest`.
    pub digest: [u8; 32],
}

/// Ties an introduction to one card and one relationship: only the two people in that chat can compute it, and it
/// differs for every card, so it links nothing for the person who carries it.
fn referral_context(canon_id: &[u8], capsule_digest: &[u8; 32]) -> [u8; 32] {
    let mut b = canon_id.to_vec();
    b.extend_from_slice(capsule_digest);
    ds_hash(CONTEXT_LABEL, &b)
}

/// The attestation's body and its one signer, not yet verified.
fn peek_referral(bytes: &[u8]) -> Option<(Vec<u8>, [u8; 16])> {
    let v = cbor::decode(bytes).ok()?;
    let [s] = v.get(2).ok()?.a().ok()? else {
        return None;
    };
    let signer = s.get(0).ok()?.b().ok()?.try_into().ok()?;
    Some((v.get(1).ok()?.b().ok()?.to_vec(), signer))
}

/// `capsule_digest` of a well-formed attestation body.
fn referral_digest(body: &[u8]) -> Option<([u8; 32], Vec<u8>)> {
    registry().check_body("ReferralAttestation", body).ok()?;
    let b = cbor::decode(body).ok()?;
    if b.get(0).ok()?.u().ok()? != intro::TYPE_REFERRAL || b.get(1).ok()?.u().ok()? != 1 {
        return None;
    }
    let d = b.get(2).ok()?;
    if d.get(0).ok()?.u().ok()? != 1 {
        return None;
    }
    Some((
        d.get(1).ok()?.b32().ok()?,
        b.get(3).ok()?.b().ok()?.to_vec(),
    ))
}

pub(crate) fn read_capsule(bytes: &[u8]) -> Option<Capsule> {
    if bytes.len() > MAX_CONTACT_BYTES {
        return None;
    }
    let pk = intro::peek_body(bytes)
        .ok()?
        .get(5)
        .ok()?
        .b()
        .ok()?
        .to_vec();
    let c = intro::open_intro(bytes, intro::LBL_CAPSULE_SIG, &pk).ok()?;
    registry()
        .check_body("ContactCapsule", &c.body_bytes)
        .ok()?;
    let b = &c.body;
    if b.get(0).ok()?.u().ok()? != intro::TYPE_CAPSULE || b.get(1).ok()?.u().ok()? != 1 {
        return None;
    }
    let inner = b.get(6).ok()?.b().ok()?;
    let d = intro::open_intro(inner, intro::LBL_DESCRIPTOR_SIG, &pk).ok()?;
    registry()
        .check_body("ContactDescriptor", &d.body_bytes)
        .ok()?;
    let desc = intro::read_descriptor(&d.body).ok()?;
    if b.get(3).ok()?.b().ok()? != desc.descriptor_id || desc.intro_service.is_empty() {
        return None;
    }
    Some(Capsule {
        share_id: desc.descriptor_id,
        intro_pk: pk,
        name: sanitize_label(&desc.label),
        service: desc.intro_service,
        expires_at_s: desc.expires_at_s.min(b.get(7).ok()?.u().ok()?),
        digest: ds_hash(intro::LBL_CAPSULE_HASH, &c.body_bytes),
    })
}

/// The line a card travels with; the name is the subject's own.
fn card_text(c: &Capsule) -> String {
    let name = if c.name.is_empty() {
        "New contact"
    } else {
        &c.name
    };
    format!("Contact: {name}")
}

/// The introduction that came with a message's card, when it is about that card. The holder cannot check who signed
/// it and need not: only the card's subject judges it.
fn referral_of(m: &Msg, card: &Capsule) -> Option<Vec<u8>> {
    let ext = cbor::decode(&unhex(m.ext.as_deref()?).ok()?).ok()?;
    let r = present::parse_extensions(Some(&ext))?.referral?;
    let (body, _) = peek_referral(&r)?;
    (referral_digest(&body)?.0 == card.digest).then_some(r)
}

/// The card a message still carries: its text is the line that names the card's subject, so an edit drops the card
/// (EVENT_MODEL, extension rule 6) and no other words can stand beside it.
fn card_of(m: &Msg) -> Option<Capsule> {
    if m.deleted {
        return None;
    }
    let ext = cbor::decode(&unhex(m.ext.as_deref()?).ok()?).ok()?;
    let c = read_capsule(&present::parse_extensions(Some(&ext))?.contact?)?;
    (m.text == card_text(&c)).then_some(c)
}

/// `peer_cards` is keyed `ConversationID/sender device`: each of a contact's devices turns sharing on and off by itself.
fn conv_of(key: &str) -> &str {
    key.split('/').next().unwrap_or(key)
}

/// The newest card any of a contact's devices holds out.
pub(crate) fn held_card<'a>(app: &'a AppState, conv: &str) -> Option<&'a str> {
    (app.peer_cards.iter())
        .filter(|(k, c)| conv_of(k) == conv && c.capsule.is_some())
        .max_by_key(|(_, c)| c.seq)
        .and_then(|(_, c)| c.capsule.as_deref())
}

/// Where a shared card stands for the person looking at it.
fn state_of(c: &Capsule, outgoing: bool, app: &AppState, now_s: u64) -> ContactCardState {
    let id = hex(&c.share_id);
    if app.invites.values().any(|i| i.card && i.invite_id == id) {
        ContactCardState::Own
    } else if (app.card_connects.get(&id)).is_some_and(|conv| app.relationships.contains_key(conv))
    {
        ContactCardState::Requested
    } else if outgoing {
        ContactCardState::Shared
    } else if app.peer_cards.iter().any(|(key, held)| {
        app.relationships.contains_key(conv_of(key))
            && held.share_id.as_deref() == Some(id.as_str())
    }) {
        ContactCardState::Contact
    } else if c.expires_at_s <= now_s {
        ContactCardState::Expired
    } else {
        ContactCardState::Connect
    }
}

/// The card a message carries, if it is a valid one.
pub(crate) fn card_view(m: &Msg, app: &AppState, now_s: u64) -> Option<ContactCardView> {
    let c = card_of(m)?;
    Some(ContactCardView {
        introduces: referral_of(m, &c).is_some(),
        state: state_of(&c, m.outgoing, app, now_s),
        expires_at: c.expires_at_s.saturating_mul(1000),
        name: c.name,
    })
}

/// Put a message's card into its timeline item.
pub(crate) fn fill_card(item: &mut TimelineItem, m: &Msg, app: &AppState, now_s: u64) {
    let Some(card) = card_view(m, app, now_s) else {
        return;
    };
    let (TimelineItem::Incoming { presentation, .. } | TimelineItem::Outgoing { presentation, .. }) =
        item;
    presentation.get_or_insert_default().contact_card = Some(card);
}

/// Signed by a device of this contact that their verified account state lists as active.
fn signed_by_contact(r: &Relationship, device: &[u8; 16], bytes: &[u8]) -> bool {
    let Some(head) = (unhex(&r.peer_acs_body).ok()).and_then(|b| Acs::from_body(&b).ok()) else {
        return false;
    };
    let cred = (r.peer_credentials.iter())
        .filter_map(|c| Credential::from_body(&unhex(c).ok()?).ok())
        .find(|c| {
            c.device_id == *device
                && c.account_id == head.account_id
                && (head.credentials.iter()).any(|(d, h)| *d == c.device_id && *h == c.hash())
        });
    cred.is_some_and(|c| {
        head.device_active(device)
            && sig::open_envelope(
                bytes,
                intro::LBL_REFERRAL_SIG,
                PROFILE_V1,
                sig::ROLE_DEVICE,
                device,
                &c.signing_pk,
            )
            .is_ok()
    })
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    fn my_card_op(&self) -> Option<OperationId> {
        (self.st.app.invites.values())
            .find(|i| i.card && !i.revoked)
            .map(|i| i.operation_id.clone())
    }

    /// Close the record at the Home and forget it: every capsule that names it stops working.
    fn close_card(&mut self) {
        let Some(op) = self.my_card_op() else {
            return;
        };
        let revoke = self.rand_id("contact-card-end");
        let _ = self.revoke_invite(&revoke, &op);
        // What was not published yet never is.
        (self.st.app.outbox).retain(
            |e| !matches!(&e.purpose, Purpose::PutInvite { operation_id } if *operation_id == op),
        );
        if let Some(i) = self.st.app.invites.remove(&op) {
            self.st.app.cursors.remove(&i.mailbox);
        }
        self.st.app.my_card = None;
        self.st.app.my_card_expires_s = 0;
        self.st.app.my_card_digests.clear();
        self.bump_card_seq();
    }

    /// Later than any sequence handed out before, also by an install that was restored since.
    fn bump_card_seq(&mut self) {
        self.st.app.card_seq = (self.st.app.card_seq + 1).max(self.now_ms);
    }

    /// `SetContactSharing`.
    pub(super) fn set_contact_sharing(&mut self, enabled: bool) -> OutcomeClass {
        if enabled && self.offers.iter().all(|o| !o.is_valid()) && self.my_card_op().is_none() {
            return OutcomeClass::Rejected {
                reason: RejectReason::Unavailable,
            };
        }
        self.st.app.share_contact = enabled;
        if !enabled {
            self.close_card();
        }
        OutcomeClass::Committed
    }

    /// Publish the record, renew its ticket, and sign the capsule that names it.
    fn publish_card(&mut self) {
        let now = self.now_ms;
        let existing = self
            .my_card_op()
            .and_then(|op| self.st.app.invites.get(&op).cloned());
        // Someone who holds the card was blocked or removed: a new record, so the old card opens nothing for them.
        let dropped: Vec<String> = (self.st.app.card_sent.keys())
            .filter(|k| {
                let conv = k.split('/').next().unwrap_or(k);
                (self.st.app.relationships.get(conv)).is_none_or(|r| r.blocked)
            })
            .cloned()
            .collect();
        let existing = if existing.is_some() && !dropped.is_empty() {
            for k in &dropped {
                self.st.app.card_sent.remove(k);
            }
            self.close_card();
            None
        } else {
            existing
        };
        let due = existing.as_ref().is_none_or(|i| {
            i.expires_at.saturating_sub(now) < address::ADDRESS_RENEW_BEFORE_MS
                || (i.ticket_uses >= address::ADDRESS_TICKET_USES
                    && now.saturating_sub(i.ticket_opened_ms) >= address::ADDRESS_REUSE_ROTATE_MS)
        });
        // One publication at a time: a Home that cannot be reached is not given a second ticket meanwhile.
        let pending = existing.as_ref().is_some_and(|i| {
            self.st.app.outbox.iter().any(|e| {
                matches!(&e.purpose, Purpose::PutInvite { operation_id } if *operation_id == i.operation_id)
            })
        });
        // The capsule outlives ticket changes: the same key and share id stay good, so contacts are only sent a new one
        // when theirs is new or about to expire. A stranger who uses up a ticket cannot make this send anything.
        let stale = self.st.app.my_card.is_none()
            || (self.st.app.my_card_expires_s.saturating_mul(1000)).saturating_sub(now)
                < address::ADDRESS_RENEW_BEFORE_MS;
        if (!due && !stale) || pending {
            return;
        }
        let mut rec = match existing {
            Some(rec) => rec,
            None => {
                let Some(home) =
                    (self.offers.iter().find(|o| o.is_valid())).map(|o| o.relay_uri.clone())
                else {
                    return;
                };
                let id = self.rand16();
                let mut ikm = arr32(self.rng);
                let (seed, pk) = hpke::derive_key_pair(&ikm);
                let seed = zeroize::Zeroizing::new(seed);
                zeroize::Zeroize::zeroize(&mut ikm);
                let Ok(signer) = self.intro_signer(&id) else {
                    return;
                };
                InviteRec {
                    auto_accept_until_ms: 0,
                    operation_id: self.rand_id("contact-card"),
                    invite_id: hex(&id),
                    link: String::new(),
                    expires_at: 0,
                    mailbox: hex(&id),
                    request_seed: hex(&*seed).into(),
                    request_digest: hex(&request_key_digest(&pk)),
                    intro_pk: hex(&signer.public()),
                    intro_service: Some(home),
                    revoked: false,
                    used: false,
                    address: None,
                    group_link: None,
                    card: true,
                    ticket_id: None,
                    previous_ticket: None,
                    ticket_uses: 0,
                    ticket_opened_ms: 0,
                    previous_request_seed: None,
                    previous_request_digest: None,
                    previous_expires_at: 0,
                }
            }
        };
        let (Ok(id), Some(home)) = (h16(&rec.invite_id), rec.intro_service.clone()) else {
            return;
        };
        let Ok(signer) = self.intro_signer(&id) else {
            return;
        };
        let label = self.st.app.label.clone();
        let Some(call) = self.open_rotating_ticket(
            &mut rec,
            &signer,
            &label,
            None,
            intro::PAYLOAD_LIMIT_BYTES,
            u64::MAX,
        ) else {
            return;
        };
        let expires_s = rec.expires_at / 1000;
        let op = rec.operation_id.clone();
        self.st.app.invites.insert(op.clone(), rec);
        self.enqueue(call, Purpose::PutInvite { operation_id: op });
        if !stale {
            return;
        }
        let descriptor = intro::sign_intro(
            &signer,
            intro::LBL_DESCRIPTOR_SIG,
            intro::descriptor_body(&id, &label, &home, expires_s, None),
            self.rng,
        );
        let body = cbor::encode(&V::M(vec![
            (0, V::U(intro::TYPE_CAPSULE)),
            (1, V::U(1)),
            (2, V::U(1)),
            (3, V::B(id.to_vec())),
            (5, V::B(signer.public())),
            (6, V::B(descriptor)),
            (7, V::U(expires_s)),
        ]));
        let digests = &mut self.st.app.my_card_digests;
        digests.push(hex(&ds_hash(intro::LBL_CAPSULE_HASH, &body)));
        if digests.len() > OWN_DIGESTS {
            digests.remove(0);
        }
        let capsule = intro::sign_intro(&signer, intro::LBL_CAPSULE_SIG, body, self.rng);
        self.st.app.my_card = Some(hex(&capsule));
        self.st.app.my_card_expires_s = expires_s;
        self.bump_card_seq();
    }

    /// Run after every transition: keep the card published while sharing is on, and hand the newest card (or its
    /// withdrawal) to every device of every active contact that does not have it, a few per transaction.
    pub(super) fn maintain_contact_card(&mut self) {
        if self.st.device.is_none() {
            return;
        }
        if self.st.app.share_contact {
            self.publish_card();
        }
        let seq = self.st.app.card_seq;
        if seq == 0 {
            return;
        }
        let card = self.st.app.my_card.as_deref().and_then(|h| unhex(h).ok());
        let mut due: Vec<(String, Option<String>)> = vec![];
        for r in self.st.app.relationships.values() {
            if r.state != RelState::Active || r.blocked || r.peer_closed_at.is_some() {
                continue;
            }
            // A withdrawal goes only to those who were handed a card.
            let wants = |key: &str| match self.st.app.card_sent.get(key) {
                Some(sent) => *sent < seq,
                None => card.is_some(),
            };
            if wants(&r.id) {
                due.push((r.id.clone(), None));
            }
            for (dev, sibling) in self.conv_devices(r) {
                if !sibling && wants(&format!("{}/{dev}", r.id)) {
                    due.push((r.id.clone(), Some(dev)));
                }
            }
        }
        if due.is_empty() {
            return;
        }
        let mut fields = vec![
            (0, V::U(KIND_CONTACT_CARD)),
            (1, V::U(VERSION)),
            (2, V::U(seq)),
        ];
        if let Some(c) = &card {
            fields.push((3, V::B(c.clone())));
        }
        let payload = cbor::encode(&V::M(fields));
        for (conv, dev) in due.into_iter().take(PER_PASS) {
            // A newer card for someone who holds one is deposited quietly: it is no message, so it wakes nothing
            // (ADR-0387). The first card and a withdrawal go like any control payload.
            let target = match &dev {
                Some(dev) => format!("{conv}/{dev}"),
                None => conv.clone(),
            };
            let quiet = card.is_some() && self.st.app.card_sent.contains_key(&target);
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
                if quiet
                    && let Some(NetCall::Deposit { quiet, .. }) =
                        self.st.app.outbox.last_mut().map(|e| &mut e.call)
                {
                    *quiet = true;
                }
                self.st.app.card_sent.insert(key, seq);
            }
        }
    }

    /// A contact's card, or its withdrawal. Only a strictly newer sequence is taken.
    pub(super) fn on_contact_card(&mut self, conv: &str, sender: &[u8; 16], p: &V) -> bool {
        let Some(seq) = p.get(2).ok().and_then(|s| s.u().ok()) else {
            return false;
        };
        if p.get(1).ok().and_then(|v| v.u().ok()) != Some(VERSION) {
            return false;
        }
        let key = format!("{conv}/{}", hex(sender));
        let held = self.st.app.peer_cards.get(&key).map_or(0, |h| h.seq);
        if seq <= held {
            return true;
        }
        let card = match p.opt(3) {
            None => None,
            Some(c) => {
                let Ok(bytes) = c.b() else {
                    return false;
                };
                let Some(read) = read_capsule(bytes) else {
                    return false;
                };
                Some((bytes.to_vec(), read))
            }
        };
        let share_id = card.as_ref().map(|(_, c)| hex(&c.share_id));
        self.st.app.peer_cards.insert(
            key,
            PeerCard {
                seq,
                share_id,
                capsule: card.map(|(b, _)| hex(&b)),
            },
        );
        true
    }

    /// Sign "I introduced whoever gets this card" for the contact whose chat is `subject` (CONTACT_SHARING §3).
    fn sign_referral(&mut self, subject: &str, capsule_digest: &[u8; 32]) -> Option<Vec<u8>> {
        let canon = unhex(
            self.st
                .app
                .relationships
                .get(subject)?
                .canon_id
                .as_deref()?,
        )
        .ok()?;
        let body = cbor::encode(&V::M(vec![
            (0, V::U(intro::TYPE_REFERRAL)),
            (1, V::U(1)),
            (2, sig::digest(capsule_digest)),
            (3, V::B(referral_context(&canon, capsule_digest).to_vec())),
            (4, V::U(self.now_s())),
        ]));
        let rnd = arr32(self.rng);
        let d = self.st.device.as_ref()?;
        let s = d.signer.sign_with(
            &sig::ds_sig(
                intro::LBL_REFERRAL_SIG,
                PROFILE_V1,
                sig::ROLE_DEVICE,
                &d.device_id,
                &body,
            ),
            rnd,
        );
        Some(sig::envelope(
            body,
            vec![sig::signature_entry(
                &d.device_id,
                PROFILE_V1,
                sig::ROLE_DEVICE,
                s,
            )],
        ))
    }

    /// The contact who introduced a requester: the note names one of our cards, its context is that of a chat with a
    /// contact who is still one, and a device their account lists as active signed it. Anything else is no label.
    pub(super) fn introducer(&mut self, referrals: &[Vec<u8>]) -> Option<String> {
        for bytes in referrals {
            let Some((body, device)) = peek_referral(bytes) else {
                continue;
            };
            let Some((digest, context)) = referral_digest(&body) else {
                continue;
            };
            let used = hex(&sig::ds_hash(CONTEXT_LABEL, &body));
            if !self.st.app.my_card_digests.contains(&hex(&digest))
                || self.st.app.referrals_seen.contains(&used)
            {
                continue;
            }
            let found = (self.st.app.relationships.values())
                .find(|r| {
                    r.state == RelState::Active
                        && !r.blocked
                        && r.peer_closed_at.is_none()
                        && (r.canon_id.as_deref().and_then(|c| unhex(c).ok()))
                            .is_some_and(|c| referral_context(&c, &digest)[..] == context[..])
                })
                .filter(|r| signed_by_contact(r, &device, bytes))
                .map(|r| r.id.clone());
            if let Some(conv) = found {
                let seen = &mut self.st.app.referrals_seen;
                seen.push(used);
                if seen.len() > REFERRALS_SEEN {
                    seen.remove(0);
                }
                return Some(conv);
            }
        }
        None
    }

    /// `ShareContact`: send the card a contact handed us into another 1:1 chat.
    pub(super) fn share_contact(
        &mut self,
        op: &OperationId,
        conv: &str,
        person: &str,
        introduce: bool,
    ) -> Result<(), CoreError> {
        const KIND: &str = "ShareContact";
        let rejected = |reason| OutcomeClass::Rejected { reason };
        // Never into the subject's own chat.
        let held = (self.st.app.relationships.values())
            .find(|r| r.person_id == person && r.id != conv && !r.blocked)
            .and_then(|r| Some((r.id.clone(), unhex(held_card(&self.st.app, &r.id)?).ok()?)));
        let Some((subject, bytes, card)) =
            held.and_then(|(s, b)| read_capsule(&b).map(|c| (s, b, c)))
        else {
            self.record(op, KIND, rejected(RejectReason::NotFound), None);
            return Ok(());
        };
        if card.expires_at_s <= self.now_s() {
            self.record(op, KIND, rejected(RejectReason::Expired), None);
            return Ok(());
        }
        // The name is the subject's own, never this person's nickname for them.
        let text = card_text(&card);
        let referral = if introduce {
            let Some(r) = self.sign_referral(&subject, &card.digest) else {
                self.record(op, KIND, rejected(RejectReason::Unavailable), None);
                return Ok(());
            };
            Some(r)
        } else {
            None
        };
        let ext = present::Extensions {
            contact: Some(bytes),
            referral,
            ..Default::default()
        };
        self.compose(op, KIND, conv, Some(&text), vec![], Some(ext), None, &[])
    }

    /// `ConnectContactCard`: the person pressed Connect on a card. Ask the Home it names for its current record.
    pub(super) fn connect_contact_card(
        &mut self,
        op: &OperationId,
        conv: &str,
        message_id: &str,
    ) -> OutcomeClass {
        use RejectReason::*;
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let found = (self.st.app.relationships.get(conv))
            .and_then(|r| {
                r.messages
                    .iter()
                    .find(|m| m.id == message_id && !m.outgoing)
            })
            .and_then(|m| card_of(m).map(|c| (referral_of(m, &c), c)));
        let Some((referral, card)) = found else {
            return rejected(NotFound);
        };
        match state_of(&card, false, &self.st.app, self.now_s()) {
            ContactCardState::Connect => {}
            ContactCardState::Expired => return rejected(Expired),
            _ => return rejected(Conflict),
        }
        self.enqueue(
            NetCall::GetInvite {
                invite_id: card.share_id.to_vec(),
                service: Some(card.service),
            },
            Purpose::ResolveContactCard {
                operation_id: op.clone(),
                share_id: hex(&card.share_id),
                intro_digest: hex(&intro::key_digest(&card.intro_pk)),
                referral: referral.map(|r| hex(&r)),
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// The Home answered with the record the card names: the same checks and the same sealed request as an invite.
    pub(super) fn on_contact_card_resolved(
        &mut self,
        op: &OperationId,
        share_id: &str,
        intro_digest: &str,
        referral: Option<String>,
        record: &[u8],
    ) -> OutcomeClass {
        use RejectReason::*;
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let (Ok(id), Ok(digest)) = (h16(share_id), h32(intro_digest)) else {
            return rejected(IntegrityFailure);
        };
        let found = match read_intro_record(record, &digest, &id, self.now_s()) {
            Ok(x) if x.ticket.ticket_id[..8] == id[..8] => x,
            Ok(_) => return rejected(IntegrityFailure),
            Err(reason) => return rejected(reason),
        };
        // A second press while the first was answered.
        if (self.st.app.card_connects.get(share_id))
            .is_some_and(|c| self.st.app.relationships.contains_key(c))
        {
            return rejected(Conflict);
        }
        let peer = hex(&found.intro_pk);
        let outcome = self.send_message_request(
            op,
            OutgoingRequest {
                ticket16: found.ticket.ticket_id,
                request_key: found.request_key,
                peer_intro_pk: found.intro_pk,
                service: found.desc.intro_service,
                label: sanitize_label(&found.desc.label),
                payload_limit: found.ticket.payload_limit,
                accepted_invite: None,
                referral: referral.and_then(|r| unhex(&r).ok()),
            },
        );
        let conv = (self.st.app.relationships.values())
            .find(|r| {
                r.pending_bind
                    .as_ref()
                    .is_some_and(|p| p.peer_intro_pk == peer)
            })
            .map(|r| r.id.clone());
        if let Some(conv) = conv {
            self.st.app.card_connects.insert(share_id.to_string(), conv);
        }
        outcome
    }
}
