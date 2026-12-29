// SPDX-License-Identifier: MPL-2.0
//! First-contact objects built by Core (ADR-0181): the per-invite intro identity, the signed `ContactDescriptor`,
//! `IntroductionTicket`, `MessageRequestPayload` and `IntroIdentityBinding`.
//!
//! All four use the frozen W0 shapes, signature envelopes and domain-separation labels of
//! `spec/cddl/discovery.cddl`; a descriptor carries no account material, and the payload carries no AccountID.
//! The intro identity is a composite Ed25519 AND ML-DSA-65 key (the device construction) used with signature
//! role 4. Core derives it from a profile secret and the invite id, so nothing is stored per invite.

use crate::crypto::binding::{Acs, Credential};
use crate::crypto::cbor::{self, V};
use crate::crypto::kdf::hkdf_sha256;
use crate::crypto::rng::{CryptoRng, RngCore, arr32};
use crate::crypto::sig::{
    self, DeviceSigner, ROLE_DEVICE, ROLE_INTRO_IDENTITY, digest, ds_hash, ds_sig, envelope,
    open_envelope, signature_entry,
};
use crate::crypto::{Error, PROFILE_V1};

pub const LBL_DESCRIPTOR_SIG: &str = "OM-CONTACT-DESCRIPTOR-SIG-v1";
pub const LBL_TICKET_SIG: &str = "OM-INTRO-TICKET-SIG-v1";
pub const LBL_PAYLOAD_SIG: &str = "OM-MESSAGE-REQUEST-PAYLOAD-SIG-v1";
pub const LBL_BINDING_SIG: &str = "OM-INTRO-IDENTITY-BINDING-SIG-v1";
pub const LBL_CAPSULE_SIG: &str = "OM-CONTACT-CAPSULE-SIG-v1";
pub const LBL_CAPSULE_HASH: &str = "OM-CONTACT-CAPSULE-HASH-v1";
pub const LBL_REFERRAL_SIG: &str = "OM-REFERRAL-ATTESTATION-SIG-v1";
pub const TYPE_REFERRAL: u64 = 13;

/// Core-local labels (not wire registry labels; they never leave the profile except as the link digest).
const HKDF_SALT: &[u8] = b"om-core:intro-identity/v0";
const KEY_DIGEST_LABEL: &str = "om-core:intro-key-digest/v0";
/// The `introduction_services` entry of a requester's own descriptor. A requester runs no introduction service (it
/// only submits to the inviter's), but the frozen descriptor needs one entry, so it carries this inert marker.
pub const INTRO_SERVICE_URI: &str = "om-core:intro/v0";

/// An invite link names at most this many introduction services (`intro_services[]`, DISCOVERY_FABRIC section 6).
pub const MAX_LINK_SERVICES: usize = 8;
/// Longest introduction service URI (`intro-service-ref`, spec/cddl/discovery.cddl).
pub const MAX_SERVICE_URI: usize = 2048;

/// The decoded body of an `om:invite/` link: the invite id, the digest of the intro key it commits to, and the
/// introduction services to ask (`intro_services[]`), in the inviter's order.
pub struct LinkToken {
    pub invite_id: [u8; 16],
    pub intro_digest: [u8; 32],
    pub services: Vec<String>,
}

/// `invite_id (16) || SHA-256(intro public key) (32) || OM-CBOR [* {0: introduction service URI}]`. The services are
/// locators only: the descriptor they lead to is signed by the key the digest commits to.
pub fn link_token(invite_id: &[u8; 16], intro_digest: &[u8; 32], services: &[&str]) -> Vec<u8> {
    let mut t = invite_id.to_vec();
    t.extend_from_slice(intro_digest);
    t.extend(cbor::encode(&V::A(
        services
            .iter()
            .map(|u| V::M(vec![(0, V::T((*u).into()))]))
            .collect(),
    )));
    t
}

pub fn parse_link_token(raw: &[u8]) -> Option<LinkToken> {
    if raw.len() <= 48 {
        return None; // a link from before invites named a service carries none and cannot be followed
    }
    let v = cbor::decode(&raw[48..]).ok()?;
    let list = v.a().ok()?;
    if list.is_empty() || list.len() > MAX_LINK_SERVICES {
        return None;
    }
    let services = list
        .iter()
        .map(|e| {
            let u = e.get(0).ok()?.t().ok()?;
            (!u.is_empty() && u.len() <= MAX_SERVICE_URI).then(|| u.to_string())
        })
        .collect::<Option<Vec<_>>>()?;
    Some(LinkToken {
        invite_id: raw[..16].try_into().ok()?,
        intro_digest: raw[16..48].try_into().ok()?,
        services,
    })
}

pub const TYPE_DESCRIPTOR: u64 = 11;
pub const TYPE_CAPSULE: u64 = 12;
pub const TYPE_TICKET: u64 = 15;
pub const TYPE_PAYLOAD: u64 = 20;
pub const TYPE_BINDING: u64 = 21;

/// Largest sealed request payload a Core-issued ticket allows (`payload_limit_bytes`).
pub const PAYLOAD_LIMIT_BYTES: u64 = 32_768;
/// The same for a group link's ticket (ADR-0373): a request to join carries a KeyPackage and an account's proof.
pub const LINK_PAYLOAD_LIMIT_BYTES: u64 = 65_536;
/// ChaCha20-Poly1305 tag appended to the HPKE ciphertext.
pub const AEAD_TAG_BYTES: u64 = 16;
/// Whole `MessageRequest` bytes accepted from the relay before any parsing.
pub const MAX_REQUEST_BYTES: usize = 40_000;
/// The same in a group link's mailbox (the `MessageRequest` bound of the registry).
pub const MAX_LINK_REQUEST_BYTES: usize = 73_728;
/// The descriptor `subject_hint` bound (bytes).
const SUBJECT_HINT_MAX: usize = 64;

/// Derive the invite's intro identity: `HKDF-SHA256(salt, intro_root, invite_id)` into the two signer seeds.
pub fn derive_signer(root: &[u8; 32], invite_id: &[u8; 16]) -> DeviceSigner {
    let mut out = [0u8; 64];
    hkdf_sha256(HKDF_SALT, root, invite_id, &mut out);
    let s = DeviceSigner {
        ed_seed: out[..32].try_into().expect("32"),
        mldsa_seed: out[32..].try_into().expect("32"),
    };
    zeroize::Zeroize::zeroize(&mut out);
    s
}

/// What the invite link commits to.
pub fn key_digest(intro_public_key: &[u8]) -> [u8; 32] {
    ds_hash(KEY_DIGEST_LABEL, intro_public_key)
}

fn hint(label: &str) -> Option<String> {
    let mut out = String::new();
    for c in label.chars() {
        if out.len() + c.len_utf8() > SUBJECT_HINT_MAX {
            break;
        }
        out.push(c);
    }
    let out = out.trim().to_string();
    (!out.is_empty()).then_some(out)
}

pub fn request_key_struct(request_public_key: &[u8]) -> V {
    V::M(vec![
        (0, V::U(PROFILE_V1)),
        (1, V::B(request_public_key.to_vec())),
    ])
}

/// `ContactDescriptor` body (type 11). `request_key` is present on an inviter descriptor only.
pub fn descriptor_body(
    descriptor_id: &[u8; 16],
    label: &str,
    intro_service: &str,
    expires_at_s: u64,
    request_key: Option<&[u8]>,
) -> Vec<u8> {
    address_descriptor_body(
        descriptor_id,
        label,
        intro_service,
        expires_at_s,
        request_key,
        None,
    )
}

/// A ContactDescriptor that also names its address (ADR-0290): `alias` (key 4) is the canonical name and `alias_scope`
/// (key 5) the domain, both signed by the address's intro identity, so a directory cannot move a descriptor to another
/// address.
pub fn address_descriptor_body(
    descriptor_id: &[u8; 16],
    label: &str,
    intro_service: &str,
    expires_at_s: u64,
    request_key: Option<&[u8]>,
    address: Option<(&str, &str)>,
) -> Vec<u8> {
    let mut m = vec![
        (0, V::U(TYPE_DESCRIPTOR)),
        (1, V::U(1)),
        (2, V::B(descriptor_id.to_vec())),
    ];
    if let Some(h) = hint(label) {
        m.push((3, V::T(h)));
    }
    if let Some((name, domain)) = address {
        m.push((4, V::T(name.into())));
        m.push((5, V::T(domain.into())));
    }
    m.push((6, V::A(vec![V::U(1)])));
    m.push((7, V::A(vec![V::M(vec![(0, V::T(intro_service.into()))])])));
    m.push((12, V::U(expires_at_s)));
    m.push((13, V::M(vec![(0, V::U(1))])));
    if let Some(pk) = request_key {
        m.push((15, request_key_struct(pk)));
    }
    cbor::encode(&V::M(m))
}

/// `IntroductionTicket` body (type 15), issued by the recipient's Core: single use, small payload, no attachments
/// or calls, and an empty `admission_proof` (no IntroGate adapter exists yet; ADR-0181 section 4).
pub fn ticket_body(
    invite_id: &[u8; 16],
    service_binding: &[u8; 32],
    expires_at_s: u64,
    nonce: &[u8; 16],
    request_public_key: &[u8],
) -> Vec<u8> {
    uses_ticket_body(
        invite_id,
        service_binding,
        expires_at_s,
        nonce,
        request_public_key,
        1,
        PAYLOAD_LIMIT_BYTES,
    )
}

/// The same ticket with `max_uses` other than 1: a published address's rotating ticket (ADR-0290; 1..=16, the IntroGate's
/// own limit), and for a group link its larger payload.
pub fn uses_ticket_body(
    ticket_id: &[u8; 16],
    service_binding: &[u8; 32],
    expires_at_s: u64,
    nonce: &[u8; 16],
    request_public_key: &[u8],
    max_uses: u64,
    payload_limit: u64,
) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(TYPE_TICKET)),
        (1, V::U(1)),
        (2, V::B(ticket_id.to_vec())),
        (3, V::B(service_binding.to_vec())),
        (4, V::U(expires_at_s)),
        (5, V::U(max_uses.clamp(1, 16))),
        (6, V::U(payload_limit)),
        (7, V::Bool(false)),
        (8, V::Bool(false)),
        (9, V::B(nonce.to_vec())),
        (11, request_key_struct(request_public_key)),
    ]))
}

pub struct RouteEntry<'a> {
    pub relay_uri: &'a str,
    pub capability: &'a [u8],
    pub expires_at_s: u64,
}

/// `MessageRequestPayload` body (type 20). No AccountID, ACS, credentials or chain.
pub fn payload_body(
    ticket_id: &[u8; 16],
    request_key_digest: &[u8; 32],
    sender_intro_identity: &[u8],
    sender_descriptor: &[u8],
    reply_route: &RouteEntry<'_>,
    reply_delivery_key: V,
) -> Vec<u8> {
    extended_payload_body(
        ticket_id,
        request_key_digest,
        sender_intro_identity,
        sender_descriptor,
        reply_route,
        reply_delivery_key,
        None,
    )
}

/// The same with the sharer's signed `ReferralAttestation` as key 7 (CONTACT_SHARING §3, ADR-0435).
pub fn referred_payload_body(
    ticket_id: &[u8; 16],
    request_key_digest: &[u8; 32],
    sender_intro_identity: &[u8],
    sender_descriptor: &[u8],
    reply_route: &RouteEntry<'_>,
    reply_delivery_key: V,
    referral: Option<&[u8]>,
) -> Vec<u8> {
    let body = payload_body(
        ticket_id,
        request_key_digest,
        sender_intro_identity,
        sender_descriptor,
        reply_route,
        reply_delivery_key,
    );
    let (Some(referral), Ok(V::M(mut m))) = (referral, cbor::decode(&body)) else {
        return body;
    };
    m.push((7, V::A(vec![V::B(referral.to_vec())])));
    m.sort_by_key(|(k, _)| *k);
    cbor::encode(&V::M(m))
}

/// The same with the one critical extension that makes it something else than a contact request (ADR-0373): its id and
/// canonical value.
pub fn extended_payload_body(
    ticket_id: &[u8; 16],
    request_key_digest: &[u8; 32],
    sender_intro_identity: &[u8],
    sender_descriptor: &[u8],
    reply_route: &RouteEntry<'_>,
    reply_delivery_key: V,
    extension: Option<(&str, V)>,
) -> Vec<u8> {
    let mut m = vec![
        (0, V::U(TYPE_PAYLOAD)),
        (1, V::U(1)),
        (2, V::B(ticket_id.to_vec())),
        (3, digest(request_key_digest)),
        (4, V::B(sender_intro_identity.to_vec())),
        (5, V::B(sender_descriptor.to_vec())),
        (
            8,
            V::M(vec![
                (0, V::T(reply_route.relay_uri.into())),
                (1, V::B(reply_route.capability.to_vec())),
                (2, V::U(0)),
                (4, V::U(reply_route.expires_at_s)),
            ]),
        ),
        (9, reply_delivery_key),
    ];
    if let Some((id, value)) = extension {
        let entry = V::M(vec![(0, V::Bool(true)), (1, value)]);
        m.push((23, V::TM(vec![(id.to_string(), entry)])));
    }
    cbor::encode(&V::M(m))
}

/// The value of the critical extension `id` of a payload's body; any other critical extension is an error.
pub fn payload_extension<'a>(body: &'a V, id: &str) -> Result<Option<&'a V>, Error> {
    let Some(all) = body.opt(23) else {
        return Ok(None);
    };
    let mut found = None;
    for (name, entry) in all.tm()? {
        if name == id {
            found = Some(entry.get(1)?);
        } else if name.starts_with("om.critical.") || *entry.get(0)? == V::Bool(true) {
            return Err(Error::Binding("unknown critical extension"));
        }
    }
    Ok(found)
}

/// Sign `body` with an intro identity (role 4). The frozen `signature.signer` field is a 16..32 byte key id, so it
/// carries the key digest; the verifier supplies the public key (the descriptor record, or the payload's
/// `sender_intro_identity`) and checks the digest against it.
pub fn sign_intro<R: RngCore + CryptoRng>(
    signer: &DeviceSigner,
    label: &str,
    body: Vec<u8>,
    rng: &mut R,
) -> Vec<u8> {
    let pk = signer.public();
    let id = key_digest(&pk);
    let s = signer.sign(
        &ds_sig(label, PROFILE_V1, ROLE_INTRO_IDENTITY, &id, &body),
        rng,
    );
    envelope(
        body,
        vec![signature_entry(&id, PROFILE_V1, ROLE_INTRO_IDENTITY, s)],
    )
}

/// A role-4 envelope that verified: the signed body.
pub struct Opened {
    pub body: V,
    pub body_bytes: Vec<u8>,
}

/// The body of a signed envelope, NOT yet verified: used only to read the public key the payload names before
/// checking the signature against it.
pub fn peek_body(bytes: &[u8]) -> Result<V, Error> {
    cbor::decode(cbor::decode(bytes)?.get(1)?.b()?)
}

/// Verify an envelope carrying exactly one intro-identity signature, made by the key `intro_public_key` under `label`.
pub fn open_intro(bytes: &[u8], label: &str, intro_public_key: &[u8]) -> Result<Opened, Error> {
    if intro_public_key.len() != sig::PK_LEN {
        return Err(Error::Binding("intro identity key length"));
    }
    let id = key_digest(intro_public_key);
    let body_bytes = open_envelope(
        bytes,
        label,
        PROFILE_V1,
        ROLE_INTRO_IDENTITY,
        &id,
        intro_public_key,
    )?;
    let body = cbor::decode(&body_bytes)?;
    Ok(Opened { body, body_bytes })
}

/// What a verified descriptor says (the fields Core uses).
pub struct DescriptorInfo {
    pub descriptor_id: [u8; 16],
    pub label: String,
    /// `alias` and `alias_scope` (ADR-0290), when the descriptor names an address.
    pub alias: Option<String>,
    pub alias_scope: Option<String>,
    pub intro_service: String,
    pub expires_at_s: u64,
    pub request_key: Option<Vec<u8>>,
}

pub fn read_descriptor(body: &V) -> Result<DescriptorInfo, Error> {
    if body.get(0)?.u()? != TYPE_DESCRIPTOR || body.get(1)?.u()? != 1 {
        return Err(Error::Binding("not a ContactDescriptor v1"));
    }
    let request_key = match body.opt(15) {
        None => None,
        Some(rk) => {
            if rk.get(0)?.u()? != PROFILE_V1 {
                return Err(Error::Binding("request key profile"));
            }
            Some(rk.get(1)?.b()?.to_vec())
        }
    };
    Ok(DescriptorInfo {
        descriptor_id: body
            .get(2)?
            .b()?
            .try_into()
            .map_err(|_| Error::Binding("descriptor id"))?,
        label: body.opt(3).map(|t| t.t()).transpose()?.unwrap_or("").into(),
        alias: body.opt(4).map(|t| t.t().map(str::to_owned)).transpose()?,
        alias_scope: body.opt(5).map(|t| t.t().map(str::to_owned)).transpose()?,
        intro_service: body
            .get(7)?
            .a()?
            .first()
            .ok_or(Error::Binding("no introduction service"))?
            .get(0)?
            .t()?
            .into(),
        expires_at_s: body.get(12)?.u()?,
        request_key,
    })
}

pub struct TicketInfo {
    pub ticket_id: [u8; 16],
    pub service_binding: [u8; 32],
    pub expires_at_s: u64,
    pub max_uses: u64,
    pub payload_limit: u64,
    pub request_key: Option<Vec<u8>>,
}

pub fn read_ticket(body: &V) -> Result<TicketInfo, Error> {
    if body.get(0)?.u()? != TYPE_TICKET || body.get(1)?.u()? != 1 {
        return Err(Error::Binding("not an IntroductionTicket v1"));
    }
    Ok(TicketInfo {
        ticket_id: body
            .get(2)?
            .b()?
            .try_into()
            .map_err(|_| Error::Binding("ticket id"))?,
        service_binding: body
            .get(3)?
            .b()?
            .try_into()
            .map_err(|_| Error::Binding("service binding"))?,
        expires_at_s: body.get(4)?.u()?,
        max_uses: body.get(5)?.u()?,
        payload_limit: body.get(6)?.u()?,
        request_key: match body.opt(11) {
            None => None,
            Some(rk) => Some(rk.get(1)?.b()?.to_vec()),
        },
    })
}

// ---------------------------------------------------------------------------------------------- binding

/// `IntroIdentityBinding` body (type 21).
pub fn binding_body(
    account_id: &[u8; 32],
    intro_identity: &[u8],
    request_key_digest: &[u8; 32],
    acs_generation: u64,
    acs_state_hash: &[u8; 32],
    issued_at_s: u64,
) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(TYPE_BINDING)),
        (1, V::U(1)),
        (2, V::B(account_id.to_vec())),
        (3, V::B(intro_identity.to_vec())),
        (4, digest(request_key_digest)),
        (5, V::U(acs_generation)),
        (6, digest(acs_state_hash)),
        (7, V::U(issued_at_s)),
    ]))
}

/// Sign a binding with a device of the account (role `device`, signer = DeviceID).
pub fn sign_binding(
    signer: &DeviceSigner,
    device_id: &[u8; 16],
    body: Vec<u8>,
    rnd: [u8; 32],
) -> Vec<u8> {
    let s = signer.sign_with(
        &ds_sig(LBL_BINDING_SIG, PROFILE_V1, ROLE_DEVICE, device_id, &body),
        rnd,
    );
    envelope(
        body,
        vec![signature_entry(device_id, PROFILE_V1, ROLE_DEVICE, s)],
    )
}

/// What the verifier already knows and requires of a binding.
pub struct BindingExpect<'a> {
    /// The intro public key the counterpart used (committed by the link, or signed into the request).
    pub intro_identity: &'a [u8],
    pub request_key_digest: &'a [u8; 32],
}

/// A binding that verified against the account's ACS head.
pub struct VerifiedBinding {
    pub device_id: [u8; 16],
    pub credential: Credential,
}

/// Verify a signed `IntroIdentityBinding` against `head` (a verified ACS head) and the credentials supplied with it:
/// signed by a device the head lists as active and not quarantined, whose credential the head commits to; the
/// account, intro identity, request-key digest, ACS generation and ACS hash are exactly the expected ones.
pub fn verify_binding(
    bytes: &[u8],
    head: &Acs,
    credentials: &[Vec<u8>],
    expect: &BindingExpect<'_>,
) -> Result<VerifiedBinding, Error> {
    let v = cbor::decode(bytes)?;
    let sigs = v.get(2)?.a()?;
    let [s] = sigs else {
        return Err(Error::Binding("exactly one binding signature"));
    };
    let device_id: [u8; 16] = s
        .get(0)?
        .b()?
        .try_into()
        .map_err(|_| Error::Binding("binding signer is not a DeviceID"))?;
    let cred = credentials
        .iter()
        .filter_map(|c| Credential::from_body(c).ok())
        .find(|c| {
            c.device_id == device_id
                && c.account_id == head.account_id
                && head
                    .credentials
                    .iter()
                    .any(|(d, h)| *d == c.device_id && *h == c.hash())
        })
        .ok_or(Error::Binding("binding device credential not committed"))?;
    if !head.device_active(&device_id) {
        return Err(Error::Binding("binding device not active"));
    }
    let body_bytes = open_envelope(
        bytes,
        LBL_BINDING_SIG,
        PROFILE_V1,
        ROLE_DEVICE,
        &device_id,
        &cred.signing_pk,
    )?;
    let b = cbor::decode(&body_bytes)?;
    let d = |k: u64| -> Result<[u8; 32], Error> {
        let dg = b.get(k)?;
        if dg.get(0)?.u()? != 1 {
            return Err(Error::Binding("binding hash algorithm"));
        }
        dg.get(1)?.b32()
    };
    if b.get(0)?.u()? != TYPE_BINDING
        || b.get(1)?.u()? != 1
        || b.get(2)?.b()? != head.account_id
        || b.get(3)?.b()? != expect.intro_identity
        || d(4)? != *expect.request_key_digest
        || b.get(5)?.u()? != head.generation
        || d(6)? != head.hash()
    {
        return Err(Error::Binding(
            "binding does not match the expected context",
        ));
    }
    Ok(VerifiedBinding {
        device_id,
        credential: cred,
    })
}

/// A fresh 16-byte value.
pub fn rand16<R: RngCore + CryptoRng>(rng: &mut R) -> [u8; 16] {
    let mut b = [0u8; 16];
    rng.fill_bytes(&mut b);
    b
}

pub fn rand32<R: RngCore + CryptoRng>(rng: &mut R) -> [u8; 32] {
    arr32(rng)
}
