// SPDX-License-Identifier: MPL-2.0
//! CallSignal kinds 7 (participant_update) and 8 (key_epoch), frozen by ADR-0293, and 9 (pair_description), frozen by
//! ADR-0300: the group-call signals. They are the
//! plaintext of Room MLS application messages, so MLS names the sending device and the epoch; nothing here repeats
//! them. Decoding checks the registry shape, then call.cddl's per-kind presence rules; the membership rules of a
//! `key_epoch` are `group_keys::check_key_epoch`.

use super::OBJECT_TYPE;
use super::group_keys::{Participation, WRAPPED_LEN};
use crate::crypto::cbor::{self, V};
use om_codec::cbor::Value;

/// One wrap of a `key_epoch` (CallWrap).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Wrap {
    pub recipient: Participation,
    pub wrapped: [u8; WRAPPED_LEN],
    /// The pairwise HPKE encapsulation, only in the first wrap to that pair.
    pub enc: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GroupBody {
    Joined {
        join_key: Vec<u8>,
        media_flags: Option<u8>,
    },
    Left {
        media_flags: Option<u8>,
    },
    KeyEpoch {
        generation: u32,
        salt: [u8; 32],
        members: Vec<Participation>,
        wraps: Vec<Wrap>,
    },
    /// One sealed offer, answer or ICE update for one recipient participation (ADR-0300 rule 3); the seal is
    /// `group_keys::DescriptionContext`.
    PairDescription {
        recipient: Participation,
        /// 1 offer, 2 answer, 3 ice_update, 4 forward_grant (ADR-0305).
        kind: u8,
        enc: Vec<u8>,
        sealed: Vec<u8>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GroupSignal {
    pub call: [u8; 16],
    pub seq: u32,
    /// The sender's own join number.
    pub join: u8,
    pub mls_epoch: u64,
    pub body: GroupBody,
}

fn member(p: &Participation) -> V {
    V::M(vec![
        (0, V::B(p.device.to_vec())),
        (1, V::U(u64::from(p.join))),
    ])
}

/// An OM-CBOR set: elements sorted by their encoding, no duplicates (the caller passes distinct members).
fn set_of(items: Vec<V>) -> V {
    let mut encoded: Vec<(Vec<u8>, V)> = items.into_iter().map(|v| (cbor::encode(&v), v)).collect();
    encoded.sort_by(|a, b| a.0.cmp(&b.0));
    V::A(encoded.into_iter().map(|(_, v)| v).collect())
}

impl GroupSignal {
    pub(crate) fn encode(&self) -> Vec<u8> {
        let mut fields = vec![
            (0, V::U(OBJECT_TYPE)),
            (1, V::U(1)),
            (3, V::B(self.call.to_vec())),
            (4, V::U(self.seq.into())),
            (10, V::U(self.join.into())),
            (15, V::U(self.mls_epoch)),
        ];
        let kind = match &self.body {
            GroupBody::Joined {
                join_key,
                media_flags,
            } => {
                fields.push((11, V::B(join_key.clone())));
                fields.push((12, V::U(1)));
                fields.extend(media_flags.map(|f| (9, V::U(f.into()))));
                7
            }
            GroupBody::Left { media_flags } => {
                fields.push((12, V::U(2)));
                fields.extend(media_flags.map(|f| (9, V::U(f.into()))));
                7
            }
            GroupBody::KeyEpoch {
                generation,
                salt,
                members,
                wraps,
            } => {
                fields.push((13, V::U((*generation).into())));
                let wraps = wraps
                    .iter()
                    .map(|w| {
                        let mut m = vec![
                            (0, V::B(w.recipient.device.to_vec())),
                            (1, V::U(w.recipient.join.into())),
                            (2, V::B(w.wrapped.to_vec())),
                        ];
                        m.extend(w.enc.as_ref().map(|e| (3, V::B(e.clone()))));
                        V::M(m)
                    })
                    .collect();
                fields.push((
                    14,
                    V::M(vec![
                        (0, V::B(salt.to_vec())),
                        (1, set_of(members.iter().map(member).collect())),
                        (2, V::A(wraps)),
                    ]),
                ));
                8
            }
            GroupBody::PairDescription {
                recipient,
                kind,
                enc,
                sealed,
            } => {
                fields.push((16, member(recipient)));
                fields.push((17, V::U((*kind).into())));
                fields.push((18, V::B(enc.clone())));
                fields.push((19, V::B(sealed.clone())));
                9
            }
        };
        fields.push((2, V::U(kind)));
        cbor::encode(&V::M(fields))
    }

    /// Registry shape first (which also enforces 32,768 bytes and set order), then the per-kind presence rules.
    pub(crate) fn decode(bytes: &[u8]) -> Option<Self> {
        crate::flows::registry()
            .inspect_sensitive("CallSignal", bytes, Self::from_value)
            .ok()
            .flatten()
    }

    fn from_value(v: &Value) -> Option<Self> {
        let uint = |v: Option<&Value>| match v? {
            Value::Uint(n) => Some(*n),
            _ => None,
        };
        fn bstr(v: Option<&Value>) -> Option<&[u8]> {
            match v? {
                Value::Bytes(b) => Some(b),
                _ => None,
            }
        }
        fn array(v: Option<&Value>) -> Option<&[Value]> {
            match v? {
                Value::Array(a) => Some(a),
                _ => None,
            }
        }
        fn participation(v: &Value) -> Option<Participation> {
            let device = bstr(v.get(0))?.try_into().ok()?;
            let join = u8::try_from(match v.get(1)? {
                Value::Uint(n) => *n,
                _ => return None,
            })
            .ok()?;
            Participation::new(device, join).ok()
        }
        let present = |key| v.get(key).is_some();
        // Kinds 7, 8 and 9 forbid the one-to-one keys 5 to 8 and the extension key 23 carries nothing here.
        if (5..=8).any(present) {
            return None;
        }
        let call = bstr(v.get(3))?.try_into().ok()?;
        let seq = uint(v.get(4))?.try_into().ok()?;
        let join = u8::try_from(uint(v.get(10))?).ok()?;
        let mls_epoch = uint(v.get(15))?;
        let flags = || match v.get(9) {
            None => Some(None),
            Some(Value::Uint(n)) => u8::try_from(*n).ok().map(Some),
            _ => None,
        };
        let kind = uint(v.get(2))?;
        // Keys 16 to 19 belong to kind 9 alone; kind 9 takes none of the keys of kinds 7 and 8.
        if kind != 9 && (16..=19).any(present) {
            return None;
        }
        let body = match kind {
            7 => {
                if present(13) || present(14) {
                    return None;
                }
                match (uint(v.get(12))?, bstr(v.get(11))) {
                    (1, Some(key)) => GroupBody::Joined {
                        join_key: key.to_vec(),
                        media_flags: flags()?,
                    },
                    (2, None) => GroupBody::Left {
                        media_flags: flags()?,
                    },
                    _ => return None,
                }
            }
            8 => {
                if present(9) || present(11) || present(12) {
                    return None;
                }
                let epoch = v.get(14)?;
                let members = array(epoch.get(1))?
                    .iter()
                    .map(participation)
                    .collect::<Option<Vec<_>>>()?;
                let wraps = array(epoch.get(2))?
                    .iter()
                    .map(|w| {
                        Some(Wrap {
                            recipient: participation(w)?,
                            wrapped: bstr(w.get(2))?.try_into().ok()?,
                            enc: bstr(w.get(3)).map(<[u8]>::to_vec),
                        })
                    })
                    .collect::<Option<Vec<_>>>()?;
                GroupBody::KeyEpoch {
                    generation: uint(v.get(13))?.try_into().ok()?,
                    salt: bstr(epoch.get(0))?.try_into().ok()?,
                    members,
                    wraps,
                }
            }
            9 => {
                if (9..=9).chain(11..=14).any(present) {
                    return None;
                }
                let kind = u8::try_from(uint(v.get(17))?).ok()?;
                if !(1..=4).contains(&kind) {
                    return None;
                }
                GroupBody::PairDescription {
                    recipient: participation(v.get(16)?)?,
                    kind,
                    enc: bstr(v.get(18))?.to_vec(),
                    sealed: bstr(v.get(19))?.to_vec(),
                }
            }
            _ => return None,
        };
        Some(Self {
            call,
            seq,
            join,
            mls_epoch,
            body,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn p(c: u8, j: u8) -> Participation {
        Participation::new([c; 16], j).unwrap()
    }

    #[test]
    fn round_trip_each_body() {
        for body in [
            GroupBody::Joined {
                join_key: vec![1; 1216],
                media_flags: None,
            },
            GroupBody::Joined {
                join_key: vec![1; 1216],
                media_flags: Some(3),
            },
            GroupBody::Left { media_flags: None },
            GroupBody::PairDescription {
                recipient: p(2, 3),
                kind: 3,
                enc: vec![9; 1120],
                sealed: vec![1; 400],
            },
            GroupBody::KeyEpoch {
                generation: 9,
                salt: [4; 32],
                members: vec![p(3, 2), p(1, 1), p(2, 1)],
                wraps: vec![
                    Wrap {
                        recipient: p(2, 1),
                        wrapped: [5; 48],
                        enc: Some(vec![6; 1120]),
                    },
                    Wrap {
                        recipient: p(3, 2),
                        wrapped: [7; 48],
                        enc: None,
                    },
                ],
            },
        ] {
            let s = GroupSignal {
                call: [8; 16],
                seq: 4,
                join: 1,
                mls_epoch: 7,
                body,
            };
            let bytes = s.encode();
            let mut back = GroupSignal::decode(&bytes).expect("decodes");
            if let GroupBody::KeyEpoch { members, .. } = &mut back.body {
                members.sort();
            }
            let mut want = s.clone();
            if let GroupBody::KeyEpoch { members, .. } = &mut want.body {
                members.sort();
            }
            assert_eq!(back, want);
        }
    }

    fn expand(h: &serde_json::Value) -> Vec<u8> {
        use serde_json::Value as J;
        match h {
            J::String(s) => crate::crypto::unhex(s).unwrap(),
            J::Array(parts) => parts
                .iter()
                .flat_map(|p| match p {
                    J::String(s) => crate::crypto::unhex(s).unwrap(),
                    J::Object(o) => {
                        let b = crate::crypto::unhex(o["fill"].as_str().unwrap()).unwrap()[0];
                        vec![b; o["len"].as_u64().unwrap() as usize]
                    }
                    _ => panic!("hex part"),
                })
                .collect(),
            _ => panic!("hex"),
        }
    }

    /// Every frozen group-kind vector: accepted ones decode and refused ones do not. Of the semantic fixtures, the
    /// presence rules are refused here; the membership and receiver-state ones decode and are refused later
    /// (`check_key_epoch`, the group-call state).
    #[test]
    fn frozen_vectors_agree_with_the_decoder() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../verification/vectors/call-signal-vectors.json.gz"
        );
        let mut text = String::new();
        flate2::read::GzDecoder::new(std::fs::File::open(path).unwrap())
            .read_to_string(&mut text)
            .unwrap();
        let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
        let presence = [
            "participant-update-without-fields",
            "key-epoch-without-fields",
            "joined-without-join-key",
            "left-with-join-key",
            "participant-update-with-generation",
            "participant-update-with-sdp",
            "key-epoch-without-mls-epoch",
            "key-epoch-with-participation",
            "participant-update-with-recipient",
            "key-epoch-with-sealed-description",
            "pair-description-without-fields",
            "pair-description-without-recipient",
            "pair-description-without-enc",
            "pair-description-without-mls-epoch",
            "pair-description-with-sdp",
            "pair-description-with-media-flags",
            "pair-description-with-join-key",
        ];
        let (mut accepted, mut refused, mut fixtures) = (0, 0, 0);
        for v in doc["vectors"].as_array().unwrap() {
            let bytes = expand(&v["hex"]);
            let id = v["id"].as_str().unwrap();
            // Pick the group kinds with a lenient read (some refused vectors are refused for key order).
            let lenient = om_codec::cbor::Limits {
                lenient: true,
                ..om_codec::cbor::Limits::OM
            };
            let kind = om_codec::cbor::decode(&bytes, lenient, 1 << 20)
                .ok()
                .and_then(|x| x.get(2).cloned());
            if !matches!(kind, Some(Value::Uint(7..=9))) {
                continue;
            }
            let ok = GroupSignal::decode(&bytes).is_some();
            if v.get("semantic_rule").is_some() {
                let want = !presence.iter().any(|p| id.ends_with(p));
                assert_eq!(ok, want, "{id}");
                fixtures += 1;
            } else if v["expect"] == "accept" {
                assert!(ok, "{id} should decode");
                accepted += 1;
            } else {
                assert!(!ok, "{id} should be refused");
                refused += 1;
            }
        }
        assert!(
            accepted >= 19 && refused >= 44 && fixtures >= 32,
            "{accepted} {refused} {fixtures}"
        );
    }
}
