// SPDX-License-Identifier: MPL-2.0
//! `AccountRetirement` (object type 6, ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY.md section 2, ADR-0105, ADR-0294): the
//! terminal transition that closes an identity. This build signs and accepts only `user_closed` under the parent
//! constitutional rule (`authorization_kind` 1). `moved` needs a successor flow and `legacy` a LegacyPolicy, neither of
//! which exists yet, so both are refused here rather than half accepted.

use crate::control::{self, Ctx, Verdict};
use crate::crypto::binding::{Acs, Credential};
use crate::crypto::cbor::{self, V};
use crate::crypto::rng::{CryptoRng, RngCore, arr32};
use crate::crypto::sig::{self, DeviceSigner, ROLE_CONTROLLER, ds_hash, ds_sig};
use crate::crypto::{Error, PROFILE_V1, hex};
use std::collections::BTreeSet;

pub const LBL_RETIREMENT_SIG: &str = "OM-ACCOUNT-RETIREMENT-SIG-v1";
pub const LBL_RETIREMENT_HASH: &str = "OM-ACCOUNT-RETIREMENT-HASH-v1";
const OBJECT_TYPE: u64 = 6;
const VERSION: u64 = 1;
/// `reason_class` 1.
pub const REASON_USER_CLOSED: u64 = 1;
/// `authorization_kind` 1: the parent state's constitutional rule.
const AUTH_PARENT_RULE: u64 = 1;
/// Object type 6 `max_bytes` (om-object-types.json).
pub const MAX_BYTES: usize = 65_536;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Retirement {
    pub account_id: [u8; 32],
    /// `previous_state_hash`: the head this retirement ends (OM-ACS-HASH-v1).
    pub previous: [u8; 32],
    /// Informational only; never authority.
    pub effective_at: Option<u64>,
}

impl Retirement {
    pub fn body(&self) -> Vec<u8> {
        let mut f = vec![
            (0, V::U(OBJECT_TYPE)),
            (1, V::U(VERSION)),
            (2, V::B(self.account_id.to_vec())),
            (3, V::B(self.previous.to_vec())),
            (4, V::U(REASON_USER_CLOSED)),
            (8, V::U(AUTH_PARENT_RULE)),
        ];
        if let Some(t) = self.effective_at {
            f.push((7, V::U(t)));
        }
        cbor::encode(&V::M(f))
    }

    pub fn hash(&self) -> [u8; 32] {
        ds_hash(LBL_RETIREMENT_HASH, &self.body())
    }

    /// Strict: exactly the keys this build writes. A successor, a farewell note, a contest window or extensions mean a
    /// kind of retirement this build does not act on, so they are refused, never ignored.
    pub fn from_body(b: &[u8]) -> Result<Self, Error> {
        let bad = Error::Binding("retirement: unsupported or malformed body");
        let v = cbor::decode(b)?;
        let V::M(m) = &v else { return Err(bad) };
        if m.iter().any(|(k, _)| ![0, 1, 2, 3, 4, 7, 8].contains(k))
            || v.get(0)?.u()? != OBJECT_TYPE
            || v.get(1)?.u()? != VERSION
            || v.get(4)?.u()? != REASON_USER_CLOSED
            || v.get(8)?.u()? != AUTH_PARENT_RULE
        {
            return Err(bad);
        }
        let b32 = |k| -> Result<[u8; 32], Error> {
            v.get(k)?
                .b()?
                .try_into()
                .map_err(|_| Error::Binding("retirement: digest size"))
        };
        Ok(Retirement {
            account_id: b32(2)?,
            previous: b32(3)?,
            effective_at: v.opt(7).map(|x| x.u()).transpose()?,
        })
    }
}

/// Sign as each of `signers` (role `controller`).
pub fn sign<R: RngCore + CryptoRng>(
    r: &Retirement,
    signers: &[(&[u8; 16], &DeviceSigner)],
    rng: &mut R,
) -> Vec<u8> {
    let body = r.body();
    let entries = signers
        .iter()
        .map(|(id, s)| {
            let sg = s.sign_with(
                &ds_sig(LBL_RETIREMENT_SIG, PROFILE_V1, ROLE_CONTROLLER, *id, &body),
                arr32(rng),
            );
            sig::signature_entry(*id, PROFILE_V1, ROLE_CONTROLLER, sg)
        })
        .collect();
    sig::envelope(body, entries)
}

/// Would `signers` alone retire `head`? The parent rule for a retirement is a parent majority (a recovery vote is
/// not offered here), checked by the same verifier rule as every other transition.
pub fn authorized(head: &Acs, signers: &BTreeSet<[u8; 16]>) -> bool {
    let Some(pm) = control::model_of(head) else {
        return false;
    };
    let mut cm = pm.clone();
    cm.generation = pm.generation + 1;
    cm.previous = hex(&head.hash());
    cm.retirement = Some(control::Retirement {
        reason: "user_closed".into(),
    });
    let ctx = Ctx {
        signers: signers.iter().map(|d| hex(d)).collect(),
        ..Ctx::default()
    };
    matches!(control::authorize(&pm, &cm, &ctx), Verdict::Accept(_))
}

/// Verify `signed` as the retirement of the trusted `head`: it names that head's account and hash, every signature
/// is a controller signature under a credential the head commits to, and those signers alone authorize it.
pub fn verify(head: &Acs, signed: &[u8], credentials: &[Vec<u8>]) -> Result<Retirement, Error> {
    if signed.len() > MAX_BYTES {
        return Err(Error::Binding("retirement: too large"));
    }
    let v = cbor::decode(signed)?;
    let body = v.get(1)?.b()?.to_vec();
    let r = Retirement::from_body(&body)?;
    if r.account_id != head.account_id || r.previous != head.hash() {
        return Err(Error::Binding("retirement: not for the trusted head"));
    }
    let creds: Vec<Credential> = credentials
        .iter()
        .map(|c| Credential::from_body(c))
        .collect::<Result<_, _>>()?;
    let entries = v.get(2)?.a()?;
    if entries.is_empty() || entries.len() > 16 {
        return Err(Error::Binding("retirement: 1..16 signatures required"));
    }
    let mut who = BTreeSet::new();
    for e in entries {
        let id: [u8; 16] = e
            .get(0)?
            .b()?
            .try_into()
            .map_err(|_| Error::Binding("retirement: signer id"))?;
        if e.get(1)?.u()? != PROFILE_V1 || e.get(2)?.u()? != ROLE_CONTROLLER {
            return Err(Error::Binding("retirement: signature profile/role"));
        }
        let cred = creds
            .iter()
            .find(|c| {
                c.device_id == id
                    && c.account_id == head.account_id
                    && head
                        .credentials
                        .iter()
                        .any(|(d, h)| *d == id && *h == c.hash())
            })
            .ok_or(Error::Binding(
                "retirement: signer has no committed credential",
            ))?;
        sig::verify(
            &cred.signing_pk,
            &ds_sig(LBL_RETIREMENT_SIG, PROFILE_V1, ROLE_CONTROLLER, &id, &body),
            e.get(3)?.b()?,
        )?;
        if !who.insert(id) {
            return Err(Error::Binding("retirement: duplicate signer"));
        }
    }
    if !authorized(head, &who) {
        return Err(Error::Binding("retirement: not authorized by the head"));
    }
    Ok(r)
}

#[cfg(all(test, feature = "insecure-test-rng"))]
mod tests {
    use super::*;
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
    use crate::crypto::store::Device;

    fn one(rng: &mut InsecureTestRng) -> (Device, Acs, Vec<Vec<u8>>) {
        let d = Device::new(rng);
        let head = d.acs();
        let creds = vec![d.credential().body()];
        (d, head, creds)
    }

    fn closing(head: &Acs) -> Retirement {
        Retirement {
            account_id: head.account_id,
            previous: head.hash(),
            effective_at: None,
        }
    }

    #[test]
    fn a_sole_controller_closes_and_only_that_closes() {
        let mut rng = InsecureTestRng::from_label(b"retire");
        let (d, head, creds) = one(&mut rng);
        let signed = sign(&closing(&head), &[(&d.device_id, &d.signer)], &mut rng);
        assert_eq!(verify(&head, &signed, &creds).unwrap(), closing(&head));
        // One flipped byte anywhere: refused.
        for i in [signed.len() / 3, signed.len() - 2] {
            let mut bad = signed.clone();
            bad[i] ^= 1;
            assert!(verify(&head, &bad, &creds).is_err(), "byte {i}");
        }
        // Another head of the same account (a later generation) is not the one this ends.
        let mut later = head.clone();
        later.generation += 1;
        later.previous = Some(head.hash());
        assert!(verify(&later, &signed, &creds).is_err());
        // A stranger's signature over the same body: no committed credential.
        let (e, _, other) = one(&mut rng);
        let forged = sign(&closing(&head), &[(&e.device_id, &e.signer)], &mut rng);
        assert!(verify(&head, &forged, &[creds[0].clone(), other[0].clone()]).is_err());
        // Bodies this build does not act on (moved, a successor) are refused, never half read.
        let mut v = cbor::decode(&closing(&head).body()).unwrap();
        if let V::M(m) = &mut v {
            m.push((5, V::B(vec![7; 32])));
        }
        assert!(Retirement::from_body(&cbor::encode(&v)).is_err());
    }

    #[test]
    fn one_of_two_controllers_is_not_enough() {
        let mut rng = InsecureTestRng::from_label(b"retire-two");
        let (a, mut head, mut creds) = one(&mut rng);
        let mut b = Device::new(&mut rng);
        b.account_id = a.account_id;
        head.control.insert(b.device_id);
        head.credentials.push((b.device_id, b.credential().hash()));
        creds.push(b.credential().body());
        assert!(!authorized(&head, &BTreeSet::from([a.device_id])));
        let one = sign(&closing(&head), &[(&a.device_id, &a.signer)], &mut rng);
        assert!(verify(&head, &one, &creds).is_err());
        let both = sign(
            &closing(&head),
            &[(&a.device_id, &a.signer), (&b.device_id, &b.signer)],
            &mut rng,
        );
        assert!(verify(&head, &both, &creds).is_ok());
    }
}
