// SPDX-License-Identifier: MPL-2.0
//! The two signed objects of ADR-0372, with which a member's invitation completes.
//!
//! A member who may invite but not admit signs an [`InviteOffer`]; it goes to the invited person inside the invitation.
//! The person's yes is an [`InviteConsent`], signed by the device that accepts, over exactly that offer and exactly the
//! KeyPackages it releases. An admin's device that receives both can check, without believing anybody, that a member of
//! this group asked for this person and that this person said yes to it. Neither object carries authority: the Add is
//! the admin's own intent and Commit.

use super::carriage::envelope_signer;
use super::{GroupError, R, err};
use crate::crypto::cbor::{self, V};
use crate::crypto::sig::{
    DeviceSigner, ROLE_DEVICE, digest, ds_hash, ds_sig, envelope, open_envelope, signature_entry,
};
use crate::crypto::{PROFILE_V1, delivery};
use std::collections::BTreeSet;
use std::sync::OnceLock;

/// `DS-SIG` label of a signed `GroupInviteOffer` (object type 71, role `device`).
pub const LBL_OFFER_SIG: &str = "OM-GROUP-INVITE-OFFER-SIG-v1";
/// `DS-HASH` label of an offer's canonical body, as a consent names it.
pub const LBL_OFFER_HASH: &str = "OM-GROUP-INVITE-OFFER-HASH-v1";
/// `DS-SIG` label of a signed `GroupInviteConsent` (object type 72, role `device`).
pub const LBL_CONSENT_SIG: &str = "OM-GROUP-INVITE-CONSENT-SIG-v1";
/// `DS-HASH` label of the commitment by which an offer names its group.
pub const LBL_TARGET_HASH: &str = "OM-GROUP-INVITE-TARGET-HASH-v1";
/// `DS-HASH` label of a KeyPackage, as a consent names it.
pub const LBL_KEY_PACKAGE_HASH: &str = "OM-GROUP-INVITE-KEY-PACKAGE-HASH-v1";
/// How long a yes may be acted on: as long as a request keeps being repeated (ADR-0367).
pub const CONSENT_S: u64 = super::converge::KEEP_ASKING_MS / 1000;

fn c<T>(r: Result<T, crate::crypto::Error>) -> R<T> {
    r.map_err(|_| GroupError("malformed"))
}

fn registry() -> &'static om_codec::Registry {
    static REG: OnceLock<om_codec::Registry> = OnceLock::new();
    REG.get_or_init(om_codec::Registry::load_w1)
}

/// The commitment of an offer to its group. The invited person cannot read a ConversationID out of it (ADR-0189 1.1);
/// a member, and later the Welcome's state, can be checked against it.
pub fn target(invite_id: &[u8; 16], conversation_id: &[u8]) -> [u8; 32] {
    ds_hash(
        LBL_TARGET_HASH,
        &cbor::encode(&V::A(vec![
            V::B(invite_id.to_vec()),
            V::B(conversation_id.to_vec()),
        ])),
    )
}

pub fn key_package_hash(key_package: &[u8]) -> [u8; 32] {
    ds_hash(LBL_KEY_PACKAGE_HASH, key_package)
}

pub(super) fn sign(
    name: &str,
    label: &str,
    body: Vec<u8>,
    signer: &DeviceSigner,
    device: &[u8; 16],
    rnd: [u8; 32],
) -> R<Vec<u8>> {
    let s = signer.sign_with(&ds_sig(label, PROFILE_V1, ROLE_DEVICE, device, &body), rnd);
    let signed = envelope(
        body,
        vec![signature_entry(device, PROFILE_V1, ROLE_DEVICE, s)],
    );
    match registry().check(name, &signed, false) {
        Ok(_) => Ok(signed),
        Err(_) => err("malformed"),
    }
}

/// The signer and the canonical body, once the signature verifies under the key the caller holds for that device.
pub(super) fn open(
    name: &str,
    label: &str,
    signed: &[u8],
    pk_of: impl Fn(&[u8; 16]) -> Option<Vec<u8>>,
) -> R<([u8; 16], Vec<u8>)> {
    if registry().check(name, signed, false).is_err() {
        return err("malformed");
    }
    let who = envelope_signer(signed).ok_or(GroupError("malformed"))?;
    let pk = pk_of(&who).ok_or(GroupError("invite_signer_unknown"))?;
    let body = open_envelope(signed, label, PROFILE_V1, ROLE_DEVICE, &who, &pk)
        .map_err(|_| GroupError("bad_signature"))?;
    Ok((who, body))
}

fn digest_of(v: &V) -> R<[u8; 32]> {
    c(c(v.get(1))?.b32())
}

/// `GroupInviteOffer` (type 71): `inviter` asks `invitee` into one group.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteOffer {
    pub invite_id: [u8; 16],
    /// [`target`] of the group.
    pub group: [u8; 32],
    pub inviter: [u8; 32],
    pub invitee: [u8; 32],
}

impl InviteOffer {
    pub fn sign(&self, signer: &DeviceSigner, device: &[u8; 16], rnd: [u8; 32]) -> R<Vec<u8>> {
        let body = cbor::encode(&V::M(vec![
            (0, V::U(71)),
            (1, V::U(1)),
            (2, V::B(self.invite_id.to_vec())),
            (3, digest(&self.group)),
            (4, V::B(self.inviter.to_vec())),
            (5, V::B(self.invitee.to_vec())),
        ]));
        sign("GroupInviteOffer", LBL_OFFER_SIG, body, signer, device, rnd)
    }

    /// The signer, the offer, and the hash by which a consent names it.
    pub fn open(
        signed: &[u8],
        pk_of: impl Fn(&[u8; 16]) -> Option<Vec<u8>>,
    ) -> R<([u8; 16], InviteOffer, [u8; 32])> {
        let (who, body) = open("GroupInviteOffer", LBL_OFFER_SIG, signed, pk_of)?;
        let offer = Self::parse(&body)?;
        Ok((who, offer, ds_hash(LBL_OFFER_HASH, &body)))
    }

    /// Read an offer this device made or verified earlier, without checking it again.
    pub fn read(signed: &[u8]) -> R<(InviteOffer, [u8; 32])> {
        let body = super::carriage::envelope_body(signed)?;
        Ok((Self::parse(&body)?, ds_hash(LBL_OFFER_HASH, &body)))
    }

    fn parse(body: &[u8]) -> R<InviteOffer> {
        let v = c(cbor::decode(body))?;
        Ok(InviteOffer {
            invite_id: c(c(v.get(2))?.b())?
                .try_into()
                .map_err(|_| GroupError("malformed"))?,
            group: digest_of(c(v.get(3))?)?,
            inviter: c(c(v.get(4))?.b32())?,
            invitee: c(c(v.get(5))?.b32())?,
        })
    }

    /// Whether this offer is for the group `conversation_id`.
    pub fn names(&self, conversation_id: &[u8]) -> bool {
        self.group == target(&self.invite_id, conversation_id)
    }
}

/// `GroupInviteConsent` (type 72): the invited person's yes to one offer, with the KeyPackages it covers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteConsent {
    /// The hash of the offer's body.
    pub offer: [u8; 32],
    pub account: [u8; 32],
    pub key_packages: BTreeSet<[u8; 32]>,
    pub given_at: u64,
}

impl InviteConsent {
    pub fn sign(&self, signer: &DeviceSigner, device: &[u8; 16], rnd: [u8; 32]) -> R<Vec<u8>> {
        let body = cbor::encode(&V::M(vec![
            (0, V::U(72)),
            (1, V::U(1)),
            (2, digest(&self.offer)),
            (3, V::B(self.account.to_vec())),
            (
                4,
                V::A(self.key_packages.iter().map(|k| V::B(k.to_vec())).collect()),
            ),
            (5, V::U(self.given_at)),
        ]));
        sign(
            "GroupInviteConsent",
            LBL_CONSENT_SIG,
            body,
            signer,
            device,
            rnd,
        )
    }

    pub fn open(
        signed: &[u8],
        pk_of: impl Fn(&[u8; 16]) -> Option<Vec<u8>>,
    ) -> R<([u8; 16], InviteConsent)> {
        let (who, body) = open("GroupInviteConsent", LBL_CONSENT_SIG, signed, pk_of)?;
        Ok((who, Self::parse(&body)?))
    }

    /// When a consent this device verified earlier was given.
    pub fn given(signed: &[u8]) -> Option<u64> {
        let body = super::carriage::envelope_body(signed).ok()?;
        Some(Self::parse(&body).ok()?.given_at)
    }

    fn parse(body: &[u8]) -> R<InviteConsent> {
        let v = c(cbor::decode(body))?;
        Ok(InviteConsent {
            offer: digest_of(c(v.get(2))?)?,
            account: c(c(v.get(3))?.b32())?,
            key_packages: c(c(v.get(4))?.a())?
                .iter()
                .map(|k| c(k.b32()))
                .collect::<R<_>>()?,
            given_at: c(c(v.get(5))?.u())?,
        })
    }
}

/// Whether a yes given at `given_at` may still be acted on. It only ever refuses: no clock admits anyone.
pub fn consent_current(given_at: u64, now_s: u64) -> bool {
    given_at <= now_s.saturating_add(delivery::CLOCK_SKEW)
        && now_s
            <= given_at
                .saturating_add(CONSENT_S)
                .saturating_add(delivery::CLOCK_SKEW)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;

    #[test]
    fn an_offer_and_a_consent_verify_only_as_themselves_and_under_their_signer() {
        let mut rng = InsecureTestRng::from_label(b"member-invite");
        let (a, b) = (
            DeviceSigner::generate(&mut rng),
            DeviceSigner::generate(&mut rng),
        );
        let offer = InviteOffer {
            invite_id: [1; 16],
            group: target(&[1; 16], &[9; 32]),
            inviter: [2; 32],
            invitee: [3; 32],
        };
        let signed = offer.sign(&a, &[7; 16], [0; 32]).unwrap();
        let (who, back, hash) = InviteOffer::open(&signed, |_| Some(a.public())).unwrap();
        assert_eq!((who, &back), ([7; 16], &offer));
        assert!(back.names(&[9; 32]) && !back.names(&[8; 32]));
        // the same group under another invitation is another commitment
        assert_ne!(target(&[2; 16], &[9; 32]), offer.group);
        assert_eq!(
            InviteOffer::open(&signed, |_| Some(b.public()))
                .unwrap_err()
                .0,
            "bad_signature"
        );
        let consent = InviteConsent {
            offer: hash,
            account: [3; 32],
            key_packages: [key_package_hash(b"two"), key_package_hash(b"one")].into(),
            given_at: 1000,
        };
        let yes = consent.sign(&b, &[8; 16], [0; 32]).unwrap();
        assert_eq!(
            InviteConsent::open(&yes, |_| Some(b.public())).unwrap().1,
            consent
        );
        assert_eq!(
            InviteOffer::open(&yes, |_| Some(b.public())).unwrap_err().0,
            "malformed"
        );
        assert!(consent_current(1000, 1000 + CONSENT_S));
        assert!(!consent_current(
            1000,
            1001 + CONSENT_S + delivery::CLOCK_SKEW
        ));
        assert!(!consent_current(1001 + delivery::CLOCK_SKEW, 1000));
    }
}
