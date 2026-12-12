// SPDX-License-Identifier: MPL-2.0
//! The forwarding grant (ADR-0305 rules 4 and 5): the sealed plaintext of a `pair_description` with
//! `description_kind` 4. The host's device tells one joined participation which Home forwards the call, the room, that
//! participation's own seat and capability, and who holds every seat. The shape is the registered CallForwardGrant;
//! the semantic rules a receiver applies are [`ForwardGrant::check`].

use super::group_keys::Participation;
use crate::crypto::cbor::{self, V};
use om_codec::cbor::Value;
use std::collections::BTreeSet;
use zeroize::Zeroizing;

/// A grant is small; this bounds the decode well below a description's 16,384 bytes.
const GRANT_MAX_BYTES: usize = 8192;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct ForwardGrant {
    /// The host Home's HTTPS origin.
    pub home: String,
    pub room_id: [u8; 16],
    /// The recipient's own seat capability: a bearer secret for the Home, so it is wiped on drop.
    pub capability: Zeroizing<[u8; 32]>,
    /// The recipient's own seat.
    pub index: u8,
    /// Every seat and the participation that holds it, sorted by index.
    pub roster: Vec<(u8, Participation)>,
}

impl std::fmt::Debug for ForwardGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "ForwardGrant(index {}, {} seats)",
            self.index,
            self.roster.len()
        )
    }
}

/// `https://` and a host (with an optional port), and nothing else: no user, path, query or fragment.
fn https_origin(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("https://") else {
        return false;
    };
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) if !h.contains(']') || h.ends_with(']') => (h, Some(p)),
        _ => (rest, None),
    };
    let host_ok = !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'[' | b']' | b':'))
        && !host.starts_with('.')
        && !host.starts_with('-');
    let port_ok = port.is_none_or(|p| {
        !p.is_empty()
            && p.len() <= 5
            && p.bytes().all(|b| b.is_ascii_digit())
            && p.parse::<u16>().is_ok_and(|n| n > 0)
    });
    host_ok && port_ok
}

impl ForwardGrant {
    pub(crate) fn encode(&self) -> Zeroizing<Vec<u8>> {
        let mut seats: Vec<(Vec<u8>, V)> = self
            .roster
            .iter()
            .map(|(index, p)| {
                let seat = V::M(vec![
                    (0, V::U(u64::from(*index))),
                    (
                        1,
                        V::M(vec![
                            (0, V::B(p.device.to_vec())),
                            (1, V::U(u64::from(p.join))),
                        ]),
                    ),
                ]);
                (cbor::encode(&seat), seat)
            })
            .collect();
        seats.sort_by(|a, b| a.0.cmp(&b.0));
        Zeroizing::new(cbor::encode(&V::M(vec![
            (0, V::T(self.home.clone())),
            (1, V::B(self.room_id.to_vec())),
            (2, V::B(self.capability.to_vec())),
            (3, V::U(u64::from(self.index))),
            (4, V::A(seats.into_iter().map(|(_, v)| v).collect())),
        ])))
    }

    /// The registered shape only (lengths, ranges, canonical set order).
    pub(crate) fn decode(bytes: &[u8]) -> Option<Self> {
        crate::flows::registry()
            .inspect_sensitive_struct("CallForwardGrant", bytes, GRANT_MAX_BYTES, Self::from_value)
            .ok()
            .flatten()
    }

    fn from_value(v: &Value) -> Option<Self> {
        let uint = |v: Option<&Value>| match v? {
            Value::Uint(n) => u8::try_from(*n).ok(),
            _ => None,
        };
        fn bstr(v: Option<&Value>) -> Option<&[u8]> {
            match v? {
                Value::Bytes(b) => Some(b),
                _ => None,
            }
        }
        let home = match v.get(0)? {
            Value::Text(t) => t.clone(),
            _ => return None,
        };
        let capability: [u8; 32] = bstr(v.get(2))?.try_into().ok()?;
        let Value::Array(seats) = v.get(4)? else {
            return None;
        };
        let mut roster = seats
            .iter()
            .map(|s| {
                let m = s.get(1)?;
                let p =
                    Participation::new(bstr(m.get(0))?.try_into().ok()?, uint(m.get(1))?).ok()?;
                Some((uint(s.get(0))?, p))
            })
            .collect::<Option<Vec<_>>>()?;
        roster.sort_by_key(|(i, _)| *i);
        Some(Self {
            home,
            room_id: bstr(v.get(1))?.try_into().ok()?,
            capability: Zeroizing::new(capability),
            index: uint(v.get(3))?,
            roster,
        })
    }

    /// ADR-0305's rules on receipt: an HTTPS origin; unique seats and participations; seat 0 held by `sender` (the
    /// host); the recipient's own seat present and held by the recipient.
    pub(crate) fn check(&self, sender: Participation, recipient: Participation) -> bool {
        let mut indexes = BTreeSet::new();
        let mut devices = BTreeSet::new();
        let unique = self
            .roster
            .iter()
            .all(|(i, p)| indexes.insert(*i) && devices.insert(p.device));
        unique
            && https_origin(&self.home)
            && self.roster.len() >= 2
            && self.roster.iter().any(|(i, p)| *i == 0 && *p == sender)
            && self.index != 0
            && self
                .roster
                .iter()
                .any(|(i, p)| *i == self.index && *p == recipient)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(c: u8, j: u8) -> Participation {
        Participation::new([c; 16], j).unwrap()
    }

    pub(crate) fn grant() -> ForwardGrant {
        ForwardGrant {
            home: "https://home.example".into(),
            room_id: [7; 16],
            capability: Zeroizing::new([9; 32]),
            index: 1,
            roster: vec![(0, p(1, 1)), (1, p(2, 1)), (2, p(3, 2))],
        }
    }

    #[test]
    fn round_trips_and_checks() {
        let g = grant();
        let back = ForwardGrant::decode(&g.encode()).unwrap();
        assert_eq!(back, g);
        assert!(back.check(p(1, 1), p(2, 1)));
        // Seat 0 must be the sender, and the recipient must hold its own seat.
        assert!(!back.check(p(3, 2), p(2, 1)));
        assert!(!back.check(p(1, 1), p(2, 2)));
        assert!(!back.check(p(1, 1), p(3, 2)));
    }

    #[test]
    fn refuses_bad_rosters_and_homes() {
        let mut g = grant();
        g.roster.push((3, p(2, 1)));
        assert!(!g.check(p(1, 1), p(2, 1)), "one device in two seats");
        let mut g = grant();
        g.index = 0;
        assert!(!g.check(p(1, 1), p(2, 1)), "the host's own seat");
        for home in [
            "http://home.example",
            "https://home.example/path",
            "https://user@home.example",
            "https://home.example?x",
            "https://home.example#f",
            "https://home.example:0",
            "https://home.example:99999",
            "https://",
        ] {
            let mut g = grant();
            g.home = home.into();
            assert!(!g.check(p(1, 1), p(2, 1)), "{home}");
        }
        let mut g = grant();
        g.home = "https://home.example:8443".into();
        assert!(g.check(p(1, 1), p(2, 1)));
    }

    #[test]
    fn registry_refuses_out_of_range() {
        let mut g = grant();
        g.index = 64;
        assert!(ForwardGrant::decode(&g.encode()).is_none());
        let mut g = grant();
        g.roster.truncate(1);
        assert!(
            ForwardGrant::decode(&g.encode()).is_none(),
            "fewer than two seats"
        );
    }
}
