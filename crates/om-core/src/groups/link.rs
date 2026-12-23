// SPDX-License-Identifier: MPL-2.0
//! What a group link is made of (ADR-0373): the text a person shares, the request of whoever opens it, and the object
//! with which another admin's device asks to help answer it and is given the link's key.

use super::carriage::{self as cg, AccountHead, Release};
use super::member_invite::{open, sign};
use super::{GroupError, R, err};
use crate::crypto::cbor::{self, V};
use crate::crypto::sig::{DeviceSigner, ds_hash};
use std::sync::OnceLock;

/// `DS-SIG` label of a signed `GroupLinkShare` (object type 73, role `device`).
pub const LBL_SHARE_SIG: &str = "OM-GROUP-LINK-SHARE-SIG-v1";
/// `DS-HASH` label of a link, as the consent of whoever asks to join names it.
pub const LBL_LINK_HASH: &str = "OM-GROUP-LINK-HASH-v1";
/// `DS-HASH` label of a link's descriptor id at one introduction service.
pub const LBL_SERVICE_HASH: &str = "OM-GROUP-LINK-SERVICE-HASH-v1";
/// The critical extension of a `MessageRequestPayload` that makes it a request to join.
pub const EXT_REQUEST: &str = "om.critical.group-link-request.v1";
pub const PREFIX: &str = "om:group/";
/// Admins' devices that answer one link: its issuer's and two more.
pub const MAX_SERVERS: usize = 3;
pub const MAX_SERVICE: usize = 512;
pub const MAX_NAME: usize = 64;
/// Three services of the longest kind, in base64url.
const MAX_TEXT: usize = 2_600;

fn c<T>(r: Result<T, crate::crypto::Error>) -> R<T> {
    r.map_err(|_| GroupError("malformed"))
}

fn registry() -> &'static om_codec::Registry {
    static REG: OnceLock<om_codec::Registry> = OnceLock::new();
    REG.get_or_init(om_codec::Registry::load_w1)
}

fn bytes<const N: usize>(v: &V) -> R<[u8; N]> {
    c(v.b())?.try_into().map_err(|_| GroupError("malformed"))
}

/// What a consent to a link names: this link and no other, and never an invitation.
pub fn target(join_ref: &[u8], key_digest: &[u8; 32]) -> [u8; 32] {
    ds_hash(
        LBL_LINK_HASH,
        &cbor::encode(&V::A(vec![
            V::B(join_ref.to_vec()),
            V::B(key_digest.to_vec()),
        ])),
    )
}

/// The descriptor id of a link at the service in place `at` of its list.
pub fn descriptor_id(key_digest: &[u8; 32], service: &str, at: usize) -> [u8; 16] {
    let h = ds_hash(
        LBL_SERVICE_HASH,
        &cbor::encode(&V::A(vec![
            V::B(key_digest.to_vec()),
            V::T(service.into()),
            V::U(at as u64),
        ])),
    );
    h[..16].try_into().expect("16 of 32")
}

/// The link's signing identity, from its seed.
pub fn signer(seed: &[u8; 32], join_ref: &[u8]) -> R<DeviceSigner> {
    let id = (join_ref.get(..16))
        .and_then(|x| x.try_into().ok())
        .ok_or(GroupError("malformed"))?;
    Ok(crate::intro::derive_signer(seed, id))
}

/// The name a link shows, as its maker wrote it: no control characters, at most [`MAX_NAME`] bytes.
pub fn clean_name(name: &str) -> Option<String> {
    let mut out = String::new();
    for ch in name.trim().chars().filter(|x| !x.is_control()) {
        if out.len() + ch.len_utf8() > MAX_NAME {
            break;
        }
        out.push(ch);
    }
    let out = out.trim().to_string();
    (!out.is_empty()).then_some(out)
}

/// `group-link-text`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkText {
    pub join_ref: Vec<u8>,
    pub key_digest: [u8; 32],
    pub services: Vec<String>,
    pub name: String,
    pub expires_s: u64,
    pub profile: u64,
}

impl LinkText {
    pub fn to_text(&self) -> String {
        let v = V::M(vec![
            (0, V::U(1)),
            (1, V::B(self.join_ref.clone())),
            (2, V::B(self.key_digest.to_vec())),
            (3, V::A(self.services.iter().cloned().map(V::T).collect())),
            (4, V::T(self.name.clone())),
            (5, V::U(self.expires_s)),
            (6, V::U(self.profile)),
        ]);
        format!("{PREFIX}{}", crate::flows::b64url(&cbor::encode(&v)))
    }

    /// Read a link a person opened. `bad_link` for anything that is not one.
    pub fn parse(text: &str) -> R<LinkText> {
        let bad = GroupError("bad_link");
        let text = text.trim();
        if text.len() > MAX_TEXT {
            return Err(bad);
        }
        let raw = (text.strip_prefix(PREFIX))
            .and_then(crate::flows::unb64url)
            .ok_or(bad)?;
        if registry()
            .check_struct("GroupLinkText", &raw, MAX_TEXT)
            .is_err()
        {
            return Err(bad);
        }
        let read = || -> R<LinkText> {
            let v = c(cbor::decode(&raw))?;
            Ok(LinkText {
                join_ref: c(c(v.get(1))?.b())?.to_vec(),
                key_digest: bytes(c(v.get(2))?)?,
                services: c(c(v.get(3))?.a())?
                    .iter()
                    .map(|x| Ok(c(x.t())?.to_string()))
                    .collect::<R<_>>()?,
                name: c(c(v.get(4))?.t())?.to_string(),
                expires_s: c(c(v.get(5))?.u())?,
                profile: c(c(v.get(6))?.u())?,
            })
        };
        let mut link = read().map_err(|_| bad)?;
        // Shown to a person before anything is asked: the same rules as for making one.
        link.name = clean_name(&link.name).ok_or(bad)?;
        Ok(link)
    }
}

/// `ext-group-link-request`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkRequest {
    pub join_ref: Vec<u8>,
    pub invite_id: [u8; 16],
    pub consent: Vec<u8>,
    pub releases: Vec<Release>,
    pub head: AccountHead,
}

impl LinkRequest {
    pub fn encode(&self) -> R<Vec<u8>> {
        let raw = cbor::encode(&V::M(vec![
            (0, V::B(self.join_ref.clone())),
            (1, V::B(self.invite_id.to_vec())),
            (2, V::B(self.consent.clone())),
            (3, V::A(self.releases.iter().map(cg::release_v).collect())),
            (4, cg::head_v(&self.head)),
        ]));
        Self::decode(&raw)?;
        Ok(raw)
    }

    pub fn decode(raw: &[u8]) -> R<LinkRequest> {
        let max = crate::intro::LINK_PAYLOAD_LIMIT_BYTES as usize;
        if registry()
            .check_struct("GroupLinkRequestV1Extension", raw, max)
            .is_err()
        {
            return err("malformed");
        }
        let v = c(cbor::decode(raw))?;
        Ok(LinkRequest {
            join_ref: c(c(v.get(0))?.b())?.to_vec(),
            invite_id: bytes(c(v.get(1))?)?,
            consent: c(c(v.get(2))?.b())?.to_vec(),
            releases: (c(c(v.get(3))?.a())?.iter())
                .map(cg::release)
                .collect::<R<_>>()?,
            head: cg::account_head(c(v.get(4))?)?,
        })
    }
}

/// One device that answers a link.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Server {
    pub account: [u8; 32],
    pub device: [u8; 16],
    pub service: String,
}

/// `GroupLinkShare` (type 73).
#[derive(Clone, PartialEq, Eq)]
pub struct LinkShare {
    pub conversation_id: [u8; 32],
    pub join_ref: Vec<u8>,
    pub to: [u8; 16],
    pub servers: Vec<Server>,
    /// The seed and the name, from the issuer only.
    pub key: Option<(zeroize::Zeroizing<[u8; 32]>, String)>,
}

impl LinkShare {
    pub fn sign(&self, by: &DeviceSigner, device: &[u8; 16], rnd: [u8; 32]) -> R<Vec<u8>> {
        let server = |s: &Server| {
            V::M(vec![
                (0, V::B(s.account.to_vec())),
                (1, V::B(s.device.to_vec())),
                (2, V::T(s.service.clone())),
            ])
        };
        let mut m = vec![
            (0, V::U(73)),
            (1, V::U(1)),
            (2, V::B(self.conversation_id.to_vec())),
            (3, V::B(self.join_ref.clone())),
            (4, V::B(self.to.to_vec())),
            (5, V::A(self.servers.iter().map(server).collect())),
        ];
        if let Some((seed, name)) = &self.key {
            let key = V::M(vec![(0, V::B(seed.to_vec())), (1, V::T(name.clone()))]);
            m.push((6, key));
        }
        let body = cbor::encode(&V::M(m));
        sign("GroupLinkShare", LBL_SHARE_SIG, body, by, device, rnd)
    }

    pub fn open(
        signed: &[u8],
        pk_of: impl Fn(&[u8; 16]) -> Option<Vec<u8>>,
    ) -> R<([u8; 16], LinkShare)> {
        let (who, body) = open("GroupLinkShare", LBL_SHARE_SIG, signed, pk_of)?;
        let v = c(cbor::decode(&body))?;
        let share = LinkShare {
            conversation_id: bytes(c(v.get(2))?)?,
            join_ref: c(c(v.get(3))?.b())?.to_vec(),
            to: bytes(c(v.get(4))?)?,
            servers: (c(c(v.get(5))?.a())?.iter())
                .map(|s| {
                    Ok(Server {
                        account: bytes(c(s.get(0))?)?,
                        device: bytes(c(s.get(1))?)?,
                        service: c(c(s.get(2))?.t())?.to_string(),
                    })
                })
                .collect::<R<_>>()?,
            key: (v.opt(6))
                .map(|k| {
                    let seed = zeroize::Zeroizing::new(bytes(c(k.get(0))?)?);
                    Ok((seed, c(c(k.get(1))?.t())?.to_string()))
                })
                .transpose()?,
        };
        Ok((who, share))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link() -> LinkText {
        LinkText {
            join_ref: vec![7; 16],
            key_digest: [8; 32],
            services: vec!["https://home.example/".into()],
            name: "Book club".into(),
            expires_s: 1_800_000_000,
            profile: 3,
        }
    }

    #[test]
    fn a_link_reads_back_and_anything_else_is_no_link() {
        let text = link().to_text();
        assert!(text.starts_with("om:group/"));
        assert_eq!(LinkText::parse(&format!("  {text}\n")).unwrap(), link());
        for bad in ["", "om:group/", "om:invite/AAAA", &text[..text.len() - 3]] {
            assert_eq!(LinkText::parse(bad).unwrap_err().0, "bad_link", "{bad}");
        }
        let mut many = link();
        many.services = vec!["https://home.example/".into(); 4];
        assert_eq!(LinkText::parse(&many.to_text()).unwrap_err().0, "bad_link");
    }

    #[test]
    fn the_shown_name_has_no_control_characters_and_a_length() {
        assert_eq!(clean_name(" a\u{7}b\n").as_deref(), Some("ab"));
        assert_eq!(clean_name("\n \t"), None);
        assert_eq!(clean_name(&"\u{e9}".repeat(40)).unwrap().len(), 64);
    }

    #[test]
    fn a_consent_and_a_descriptor_belong_to_one_link_and_one_place() {
        let (a, d) = ([1u8; 16], [2u8; 32]);
        assert_ne!(target(&a, &d), target(&[3; 16], &d));
        assert_ne!(target(&a, &d), target(&a, &[4; 32]));
        assert_ne!(descriptor_id(&d, "x", 0), descriptor_id(&d, "x", 1));
        assert_ne!(descriptor_id(&d, "x", 0), descriptor_id(&d, "y", 0));
    }
}
