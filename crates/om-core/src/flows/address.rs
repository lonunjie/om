// SPDX-License-Identifier: MPL-2.0
//! Discovery by address (ADR-0290): publishing `name@domain`, looking one up, and sending the contact request.
//!
//! A published address is a reusable invite. Its descriptor sits at the profile's own Home under the address's id
//! (`alias_id`), signed by an intro identity derived from that id, and names the address it belongs to (`alias`,
//! `alias_scope`). Requests arrive on rotating tickets whose first 8 bytes route them to the same introduction service.
//! A lookup reads `https://<domain>/.well-known/om`, then the descriptor at the directory it names, and verifies it
//! before the person sees anything; the request is sent only on a second, separate step.

use super::*;
use crate::discovery::{self, Address};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// A ticket's life and uses: the IntroGate's own upper limits (14 days, 16 uses).
pub const ADDRESS_TICKET_TTL_MS: u64 = 14 * DAY_MS;
pub const ADDRESS_TICKET_USES: u32 = 16;
/// A ticket is replaced this long before it ends, so a lookup never finds one about to run out.
pub const ADDRESS_RENEW_BEFORE_MS: u64 = 3 * DAY_MS;
/// A ticket whose uses ran out is replaced, at most this often (a flood cannot make the Home store a ticket a second).
pub const ADDRESS_REUSE_ROTATE_MS: u64 = 60 * 60 * 1000;
/// Published addresses per profile.
pub const MAX_ADDRESSES: usize = 4;
/// A lookup's result waits this long for the person, and at most this many are kept.
pub const LOOKUP_TTL_MS: u64 = 60 * 60 * 1000;
pub const MAX_LOOKUPS: usize = 8;

/// The host of an `https://` Home URI: the default domain of an address published there.
pub(crate) fn home_host(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("https://")?;
    let auth = rest.split(['/', '?', '#']).next()?;
    if auth.contains('@') || auth.starts_with('[') {
        return None;
    }
    let host = auth.split(':').next()?;
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// The Home's origin (scheme, host and port), as a well-known document names a directory.
pub(crate) fn home_origin(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("https://")?;
    let auth = rest.split(['/', '?', '#']).next()?;
    (!auth.is_empty()).then(|| format!("https://{}", auth.to_ascii_lowercase()))
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    pub(super) fn publish_address(
        &mut self,
        op: &OperationId,
        name: &str,
        domain: Option<&str>,
    ) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        if self.st.device.is_none() {
            return rejected(RejectReason::StaleState);
        }
        let Some(home) = self
            .offers
            .iter()
            .find(|o| o.is_valid())
            .map(|o| o.relay_uri.clone())
        else {
            return rejected(RejectReason::Unavailable);
        };
        let Some(domain) = domain.map(str::to_owned).or_else(|| home_host(&home)) else {
            return rejected(RejectReason::Invalid);
        };
        if name.contains('@') {
            return rejected(RejectReason::Invalid);
        }
        let Ok(addr) = discovery::parse_address(&format!("{name}@{domain}")) else {
            return rejected(RejectReason::Invalid);
        };
        let canonical = addr.canonical();
        let live: Vec<&InviteRec> = self
            .st
            .app
            .invites
            .values()
            .filter(|i| i.address.is_some() && !i.revoked)
            .collect();
        if live
            .iter()
            .any(|i| i.address.as_deref() == Some(&canonical))
        {
            return rejected(RejectReason::Conflict);
        }
        if live.len() >= MAX_ADDRESSES {
            return rejected(RejectReason::Quota);
        }
        let alias = addr.alias_id();
        let Ok(signer) = self.intro_signer(&alias) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let intro_pk = signer.public();
        let mut ikm = arr32(self.rng);
        let (seed, pk) = hpke::derive_key_pair(&ikm);
        let seed = zeroize::Zeroizing::new(seed);
        zeroize::Zeroize::zeroize(&mut ikm);
        let mut rec = InviteRec {
            auto_accept_until_ms: 0,
            operation_id: op.clone(),
            invite_id: hex(&alias),
            link: String::new(),
            expires_at: 0,
            mailbox: hex(&alias),
            request_seed: hex(&*seed).into(),
            request_digest: hex(&request_key_digest(&pk)),
            intro_pk: hex(&intro_pk),
            intro_service: Some(home),
            revoked: false,
            used: false,
            address: Some(canonical),
            group_link: None,
            card: false,
            ticket_id: None,
            previous_ticket: None,
            ticket_uses: 0,
            ticket_opened_ms: 0,
            previous_request_seed: None,
            previous_request_digest: None,
            previous_expires_at: 0,
        };
        let Some(call) = self.open_address_ticket(&mut rec, &addr) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        self.st.app.invites.insert(op.clone(), rec);
        self.enqueue(
            call,
            Purpose::PutInvite {
                operation_id: op.clone(),
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// Open a fresh ticket for a published address and sign the descriptor and ticket that name it. The current ticket
    /// becomes the previous one, which the Home and this Core keep accepting until it ends. A renewal also makes a new
    /// request key (ADR-0308); the old one stays only for the previous ticket, so a key taken from this device later
    /// opens at most the requests of the last two tickets.
    fn open_address_ticket(&mut self, rec: &mut InviteRec, addr: &Address) -> Option<NetCall> {
        let signer = self.intro_signer(&h16(&rec.invite_id).ok()?).ok()?;
        let label = self.st.app.label.clone();
        self.open_rotating_ticket(
            rec,
            &signer,
            &label,
            Some((&addr.name, &addr.domain)),
            intro::PAYLOAD_LIMIT_BYTES,
            u64::MAX,
        )
    }

    /// The same for anything reusable: `signer` is its intro identity, and no ticket outlives `end_ms`.
    pub(super) fn open_rotating_ticket(
        &mut self,
        rec: &mut InviteRec,
        signer: &crate::crypto::sig::DeviceSigner,
        label: &str,
        address: Option<(&str, &str)>,
        payload_limit: u64,
        end_ms: u64,
    ) -> Option<NetCall> {
        let alias = h16(&rec.invite_id).ok()?;
        let home = rec.intro_service.clone()?;
        if rec.ticket_id.is_some() {
            let mut ikm = arr32(self.rng);
            let (seed, pk) = hpke::derive_key_pair(&ikm);
            let seed = zeroize::Zeroizing::new(seed);
            zeroize::Zeroize::zeroize(&mut ikm);
            rec.previous_request_seed =
                Some(std::mem::replace(&mut rec.request_seed, hex(&*seed).into()));
            rec.previous_request_digest = Some(std::mem::replace(
                &mut rec.request_digest,
                hex(&request_key_digest(&pk)),
            ));
            rec.previous_expires_at = rec.expires_at;
        }
        let pk = hpke::public_key(&h32(&rec.request_seed).ok()?);
        let intro_pk = signer.public();
        let intro_digest = intro::key_digest(&intro_pk);
        let mut ticket = [0u8; 16];
        ticket[..8].copy_from_slice(&alias[..8]);
        self.rng.fill_bytes(&mut ticket[8..]);
        let expires_at = (self.now_ms + ADDRESS_TICKET_TTL_MS).min(end_ms);
        let nonce = self.rand16();
        let descriptor = intro::sign_intro(
            signer,
            intro::LBL_DESCRIPTOR_SIG,
            intro::address_descriptor_body(
                &alias,
                label,
                &home,
                expires_at / 1000,
                Some(&pk),
                address,
            ),
            self.rng,
        );
        let ticket_signed = intro::sign_intro(
            signer,
            intro::LBL_TICKET_SIG,
            intro::uses_ticket_body(
                &ticket,
                &intro_digest,
                expires_at / 1000,
                &nonce,
                &pk,
                u64::from(ADDRESS_TICKET_USES),
                payload_limit,
            ),
            self.rng,
        );
        let record = cbor::encode(&V::M(vec![
            (1, V::B(descriptor)),
            (2, V::B(ticket_signed)),
            (3, V::B(intro_pk)),
        ]));
        rec.previous_ticket = rec.ticket_id.take();
        rec.ticket_id = Some(hex(&ticket));
        rec.ticket_uses = 0;
        rec.ticket_opened_ms = self.now_ms;
        rec.expires_at = expires_at;
        Some(NetCall::PutInvite {
            invite_id: alias.to_vec(),
            descriptor: record,
            expires_at,
            payload_limit,
            ticket_id: Some(ticket.to_vec()),
            max_uses: Some(ADDRESS_TICKET_USES),
        })
    }

    /// Replace each published address's ticket before it ends, or once its uses ran out (at most hourly). Runs after
    /// every transition; a replacement's result is not an operation of the person's.
    pub(super) fn maintain_addresses(&mut self) {
        let now = self.now_ms;
        // A previous ticket that has ended takes its request key with it (ADR-0308).
        for rec in self.st.app.invites.values_mut() {
            if rec.previous_expires_at != 0 && rec.previous_expires_at <= now {
                rec.previous_ticket = None;
                rec.previous_request_seed = None;
                rec.previous_request_digest = None;
                rec.previous_expires_at = 0;
            }
        }
        let due: Vec<OperationId> = self
            .st
            .app
            .invites
            .values()
            .filter(|i| i.address.is_some() && !i.revoked && i.ticket_id.is_some())
            .filter(|i| {
                i.expires_at.saturating_sub(now) < ADDRESS_RENEW_BEFORE_MS
                    || (i.ticket_uses >= ADDRESS_TICKET_USES
                        && now.saturating_sub(i.ticket_opened_ms) >= ADDRESS_REUSE_ROTATE_MS)
            })
            .map(|i| i.operation_id.clone())
            .collect();
        for op in due {
            let Some(mut rec) = self.st.app.invites.get(&op).cloned() else {
                continue;
            };
            let Some(addr) = rec
                .address
                .as_deref()
                .and_then(|a| discovery::parse_address(a).ok())
            else {
                continue;
            };
            let Some(call) = self.open_address_ticket(&mut rec, &addr) else {
                continue;
            };
            self.st.app.invites.insert(op, rec);
            let renewal = self.rand_id("address-renewal");
            self.enqueue(
                call,
                Purpose::PutInvite {
                    operation_id: renewal,
                },
            );
        }
        // Lookups the person did not act on are dropped after an hour, oldest first past the cap.
        self.st
            .app
            .lookups
            .retain(|_, l| now.saturating_sub(l.found_at_ms) < LOOKUP_TTL_MS);
        while self.st.app.lookups.len() > MAX_LOOKUPS {
            let Some(oldest) = self
                .st
                .app
                .lookups
                .iter()
                .min_by_key(|(_, l)| l.found_at_ms)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            self.st.app.lookups.remove(&oldest);
        }
    }

    /// The person looks an address up. Only the domain they typed is asked first; nothing reaches the person found.
    pub(super) fn find_address(&mut self, op: &OperationId, text: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        if self.st.device.is_none() {
            return rejected(RejectReason::StaleState);
        }
        let Ok(addr) = discovery::parse_address(text) else {
            return rejected(RejectReason::Invalid);
        };
        let canonical = addr.canonical();
        if self
            .st
            .app
            .invites
            .values()
            .any(|i| !i.revoked && i.address.as_deref() == Some(&canonical))
        {
            return rejected(RejectReason::Invalid); // our own address
        }
        self.enqueue(
            NetCall::FetchWellKnown {
                domain: addr.domain.clone(),
            },
            Purpose::ResolveAddressDomain {
                operation_id: op.clone(),
                address: canonical,
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// The domain's well-known document arrived: ask the directory it names for the address's descriptor.
    pub(super) fn on_well_known(
        &mut self,
        op: &OperationId,
        address: &str,
        bytes: &[u8],
    ) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let Ok(addr) = discovery::parse_address(address) else {
            return rejected(RejectReason::Invalid);
        };
        let Ok(doc) = discovery::parse_well_known(bytes) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let Some(directory) = doc.directory_for(&addr.name).map(str::to_owned) else {
            return rejected(RejectReason::NotFound);
        };
        self.enqueue(
            NetCall::GetInvite {
                invite_id: addr.alias_id().to_vec(),
                service: Some(directory),
            },
            Purpose::ResolveAddress {
                operation_id: op.clone(),
                address: addr.canonical(),
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// The directory answered. Everything the request will rely on is checked here, before the person sees the result:
    /// the descriptor and ticket are signed by the same intro key, name this address and its id, and carry the same
    /// request key; the ticket routes to the address's service. The intro key is compared with the one this profile
    /// last wrote to at this address, and the address with the ones it wrote to before.
    pub(super) fn on_address_resolved(
        &mut self,
        op: &OperationId,
        address: &str,
        record: &[u8],
    ) -> OutcomeClass {
        use RejectReason::*;
        let rej = |reason| OutcomeClass::Rejected { reason };
        let Ok(addr) = discovery::parse_address(address) else {
            return rej(Invalid);
        };
        let alias = addr.alias_id();
        let now_s = self.now_s();
        let parsed = (|| -> Result<_, crypto::Error> {
            if record.len() > 60_000 {
                return Err(crypto::Error::Decode("introduction record too large"));
            }
            let v = cbor::decode(record)?;
            let pk = v.get(3)?.b()?.to_vec();
            let d = intro::open_intro(v.get(1)?.b()?, intro::LBL_DESCRIPTOR_SIG, &pk)?;
            let t = intro::open_intro(v.get(2)?.b()?, intro::LBL_TICKET_SIG, &pk)?;
            Ok((pk, d, t))
        })();
        let Ok((intro_pk, d, t)) = parsed else {
            return rej(IntegrityFailure);
        };
        let (Ok(desc), Ok(ticket)) = (intro::read_descriptor(&d.body), intro::read_ticket(&t.body))
        else {
            return rej(IntegrityFailure);
        };
        let Some(pk) = desc.request_key.clone().filter(|k| k.len() == hpke::NPK) else {
            return rej(IntegrityFailure);
        };
        let digest = intro::key_digest(&intro_pk);
        if desc.descriptor_id != alias
            || desc.alias.as_deref() != Some(addr.name.as_str())
            || desc.alias_scope.as_deref() != Some(addr.domain.as_str())
            || ticket.ticket_id[..8] != alias[..8]
            || ticket.service_binding != digest
            || ticket.request_key.as_deref() != Some(pk.as_slice())
            || registry()
                .check_body("ContactDescriptor", &d.body_bytes)
                .is_err()
            || registry()
                .check_body("IntroductionTicket", &t.body_bytes)
                .is_err()
        {
            return rej(IntegrityFailure);
        }
        if desc.expires_at_s <= now_s || ticket.expires_at_s <= now_s {
            return rej(Expired);
        }
        let service = desc.intro_service.clone();
        if service.is_empty() {
            return rej(IntegrityFailure);
        }
        let canonical = addr.canonical();
        let key_changed = self
            .st
            .app
            .address_pins
            .get(&canonical)
            .is_some_and(|p| *p != hex(&digest));
        let known: Vec<Address> = self
            .st
            .app
            .address_pins
            .keys()
            .filter(|a| **a != canonical)
            .filter_map(|a| discovery::parse_address(a).ok())
            .collect();
        let looks_like = discovery::looks_like(&addr, &known).map(Address::canonical);
        self.st.app.lookups.insert(
            op.clone(),
            AddressLookupRec {
                address: canonical,
                label: sanitize_label(&desc.label),
                intro_pk: hex(&intro_pk),
                request_key: hex(&pk),
                ticket_id: hex(&ticket.ticket_id),
                payload_limit: ticket.payload_limit,
                intro_service: service,
                expires_at_s: desc.expires_at_s.min(ticket.expires_at_s),
                found_at_ms: self.now_ms,
                key_changed,
                looks_like,
            },
        );
        OutcomeClass::Committed
    }

    /// The person chose to write to a looked-up address: the same sealed request an invite gets. The address is pinned to
    /// the key that answered, so a later lookup that finds another key says so.
    pub(super) fn request_contact_by_address(
        &mut self,
        op: &OperationId,
        lookup_op: &str,
    ) -> OutcomeClass {
        use RejectReason::*;
        let rej = |reason| OutcomeClass::Rejected { reason };
        let Some(l) = self.st.app.lookups.get(lookup_op).cloned() else {
            return rej(NotFound);
        };
        if l.expires_at_s <= self.now_s()
            || self.now_ms.saturating_sub(l.found_at_ms) >= LOOKUP_TTL_MS
        {
            self.st.app.lookups.remove(lookup_op);
            return rej(Expired);
        }
        if self.st.app.relationships.values().any(|r| {
            r.state == RelState::AwaitingAcceptance
                && r.pending_bind
                    .as_ref()
                    .is_some_and(|b| b.peer_intro_pk == l.intro_pk)
        }) {
            return rej(Conflict);
        }
        let (Ok(ticket16), Ok(request_key), Ok(peer_intro_pk)) =
            (h16(&l.ticket_id), hb(&l.request_key), hb(&l.intro_pk))
        else {
            return rej(IntegrityFailure);
        };
        let out = self.send_message_request(
            op,
            OutgoingRequest {
                ticket16,
                request_key,
                peer_intro_pk: peer_intro_pk.clone(),
                service: l.intro_service.clone(),
                label: l.label.clone(),
                payload_limit: l.payload_limit,
                accepted_invite: None,
                referral: None,
            },
        );
        if out == OutcomeClass::PendingNetwork {
            self.st.app.lookups.remove(lookup_op);
            self.st
                .app
                .address_pins
                .insert(l.address, hex(&intro::key_digest(&peer_intro_pk)));
        }
        out
    }
}

/// The person's published addresses (ADR-0290), with the line a well-known document on another domain needs.
pub(crate) fn address_views(st: &ProfileState) -> Vec<AddressView> {
    st.app
        .invites
        .values()
        .filter(|i| !i.revoked)
        .filter_map(|i| {
            let address = i.address.clone()?;
            let home = i.intro_service.clone()?;
            let addr = discovery::parse_address(&address).ok()?;
            let directory = home_origin(&home)?;
            let well_known =
                (home_host(&home).as_deref() != Some(addr.domain.as_str())).then(|| {
                    serde_json::json!({
                        "om_discovery": 1,
                        "names": { addr.name.clone(): directory.clone() },
                    })
                    .to_string()
                });
            Some(AddressView {
                operation_id: i.operation_id.clone(),
                address,
                directory,
                well_known,
                renews_by: i.expires_at.saturating_sub(ADDRESS_RENEW_BEFORE_MS),
            })
        })
        .collect()
}

pub(crate) fn lookup_view(st: &ProfileState, op: &str) -> Option<AddressLookupView> {
    st.app.lookups.get(op).map(|l| AddressLookupView {
        operation_id: op.to_string(),
        address: l.address.clone(),
        label: l.label.clone(),
        intro_service: l.intro_service.clone(),
        key_changed: l.key_changed,
        looks_like: l.looks_like.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn homes_give_their_host_and_origin() {
        assert_eq!(
            home_host("https://Home.Example.org:8443/x").as_deref(),
            Some("home.example.org")
        );
        assert_eq!(
            home_origin("https://Home.Example.org:8443/x").as_deref(),
            Some("https://home.example.org:8443")
        );
        assert_eq!(home_host("http://example.org/"), None);
        assert_eq!(home_host("https://u@example.org/"), None);
    }
}
