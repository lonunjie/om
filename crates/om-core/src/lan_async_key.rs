// SPDX-License-Identifier: MPL-2.0
//! Device-local, sans-IO `fetch_async_key` responder (ADR-0279). Use one instance per local device.
//! The engine keeps the table in the encrypted profile record (digests only, ADR-0334) with [`Responder::export`] and
//! [`Responder::restore`]; the requester's pending table stays volatile.
//! The caller supplies the requester's current authenticated
//! relationship state and a distinct [`ContactRef`] per relationship, independent of the LAN frame. The caller
//! applies lifecycle events with [`Responder::retire`] even when no request arrives.

use crate::crypto::{PROFILE_V1, cbor, sha256};
use crate::direct::ErrorCode;
use crate::flows::registry;
use crate::lan::ContactRef;
use crate::lan_frame::Frame;
use om_codec::cbor::Value;
use zeroize::Zeroize;

pub const MAX_ISSUED: usize = 64;
const CAPABILITY_LENGTH: std::ops::RangeInclusive<usize> = 16..=64;

#[derive(Debug, PartialEq, Eq)]
pub enum IssueError {
    InvalidCapability,
    Expired,
    ClockRollback,
    AlreadyIssued,
    Full,
}

/// The bundle and sealing authority selected for this particular authenticated relationship and requester.
pub struct FetchGrant<'a> {
    pub relationship: ContactRef,
    /// The unchanged signed AsyncKeyBundle bytes from local key publication.
    pub signed_bundle: &'a [u8],
    /// Seals the exact bundle bytes to the authenticated requester. `None` means sealing failed.
    /// A caller without a requester-bound sealer must supply no grant.
    pub seal_to_requester: &'a mut dyn FnMut(&[u8]) -> Option<Vec<u8>>,
}

pub enum RelationshipState<'a> {
    Active {
        relationship: ContactRef,
        /// Present only while the relationship grants this requester async-key fetch authority.
        fetch_grant: Option<FetchGrant<'a>>,
    },
    Inactive,
    Blocked(ContactRef),
    Ended(ContactRef),
    Retired(ContactRef),
}

/// A sealed object to carry back to the requester, or the existing LAN error frame.
#[derive(Debug, PartialEq, Eq)]
pub enum Reply {
    Bundle {
        request_id: [u8; 16],
        sealed_bundle: Vec<u8>,
    },
    Error(Frame),
}

impl Reply {
    /// The same wire error for every denied fetch, including when there is no local device.
    pub fn unavailable(request_id: [u8; 16]) -> Self {
        Self::Error(Frame::Error {
            id: request_id,
            code: ErrorCode::Unavailable as u64,
        })
    }
}

struct Issued {
    digest: [u8; 32],
    relationship: ContactRef,
    expires_at: u64,
    used: bool,
}

impl Drop for Issued {
    fn drop(&mut self) {
        self.digest.zeroize();
    }
}

pub struct Responder {
    device_id: [u8; 16],
    // In issuance order, so the first expired entry is the oldest issued one.
    issued: Vec<Issued>,
    last_now: u64,
}

fn ct_eq(a: &[u8; 32], b: &[u8; 32]) -> bool {
    a.iter()
        .zip(b)
        .fold(0u8, |difference, (x, y)| difference | (x ^ y))
        == 0
}

impl Responder {
    pub fn new(device_id: [u8; 16]) -> Self {
        Self {
            device_id,
            issued: Vec::new(),
            last_now: 0,
        }
    }

    /// Records a fresh random capability for an already-authorized relationship before it is sent to the peer.
    /// `now` and `expires_at` are local POSIX seconds. A backwards clock fails closed. Live entries, including consumed
    /// entries, keep their slots until expiry or retirement. A full table reclaims its oldest expired entry first.
    pub fn issue(
        &mut self,
        relationship: ContactRef,
        capability: &[u8],
        now: u64,
        expires_at: u64,
    ) -> Result<(), IssueError> {
        if !self.observe_time(now) {
            return Err(IssueError::ClockRollback);
        }
        if !CAPABILITY_LENGTH.contains(&capability.len()) {
            return Err(IssueError::InvalidCapability);
        }
        if expires_at <= now {
            return Err(IssueError::Expired);
        }
        let digest = sha256(&[capability]);
        if self.find(&digest).is_some() {
            return Err(IssueError::AlreadyIssued);
        }
        if self.issued.len() == MAX_ISSUED {
            let expired = self
                .issued
                .iter()
                .position(|entry| entry.expires_at <= now)
                .ok_or(IssueError::Full)?;
            self.issued.remove(expired);
        }
        self.issued.push(Issued {
            digest,
            relationship,
            expires_at,
            used: false,
        });
        Ok(())
    }

    /// The table at rest (ADR-0334): digests, relationships, expiry and whether each was used, for this device.
    /// Expired entries are left out.
    pub(crate) fn export(&self, now: u64) -> crate::state::LanIssuedTable {
        crate::state::LanIssuedTable {
            device_id: crate::crypto::hex(&self.device_id),
            entries: self
                .issued
                .iter()
                .filter(|entry| entry.expires_at > now)
                .map(|entry| crate::state::LanIssuedRec {
                    digest: crate::crypto::hex(&entry.digest),
                    relationship: crate::crypto::hex(&entry.relationship),
                    expires_at: entry.expires_at,
                    used: entry.used,
                })
                .collect(),
        }
    }

    /// Rebuilds the table from what [`Self::export`] kept. A table for another device, a malformed entry, an expired
    /// one and anything past [`MAX_ISSUED`] are dropped, so a restart never widens what was issued.
    pub(crate) fn restore(
        device_id: [u8; 16],
        table: Option<&crate::state::LanIssuedTable>,
        now: u64,
    ) -> Self {
        let mut responder = Self::new(device_id);
        let Some(table) = table.filter(|t| t.device_id == crate::crypto::hex(&device_id)) else {
            return responder;
        };
        for rec in &table.entries {
            let (Ok(digest), Ok(relationship)) = (
                crate::crypto::unhex(&rec.digest).map(<[u8; 32]>::try_from),
                crate::crypto::unhex(&rec.relationship).map(<ContactRef>::try_from),
            ) else {
                continue;
            };
            let (Ok(digest), Ok(relationship)) = (digest, relationship) else {
                continue;
            };
            if rec.expires_at <= now
                || responder.issued.len() == MAX_ISSUED
                || responder.find(&digest).is_some()
            {
                continue;
            }
            responder.issued.push(Issued {
                digest,
                relationship,
                expires_at: rec.expires_at,
                used: rec.used,
            });
        }
        responder
    }

    /// Whether `relationship` already has an unused live capability that expires after `after` (ADR-0334 rule 3).
    pub(crate) fn has_unused_after(&self, relationship: &ContactRef, after: u64) -> bool {
        self.issued
            .iter()
            .any(|e| !e.used && &e.relationship == relationship && e.expires_at > after)
    }

    /// Discards all capabilities for a blocked, ended, or retired relationship.
    pub fn retire(&mut self, relationship: &ContactRef) {
        self.issued
            .retain(|entry| &entry.relationship != relationship);
    }

    /// Drops entries whose relationship no longer exists or is no longer active.
    pub(crate) fn retain_relationships(&mut self, mut active: impl FnMut(&ContactRef) -> bool) {
        self.issued.retain(|entry| active(&entry.relationship));
    }

    fn observe_time(&mut self, now: u64) -> bool {
        if now < self.last_now {
            return false;
        }
        self.last_now = now;
        true
    }

    fn find(&self, digest: &[u8; 32]) -> Option<usize> {
        let mut found = None;
        for (index, entry) in self.issued.iter().enumerate() {
            if ct_eq(&entry.digest, digest) {
                found = Some(index);
            }
        }
        found
    }

    /// Handles a decoded LAN fetch. Other frame kinds have no reply from this responder. All denied fetches echo
    /// the request id with the same `Unavailable` code, including failures to seal an authorized reply.
    pub fn handle(
        &mut self,
        frame: &Frame,
        now: u64,
        relationship_state: RelationshipState<'_>,
    ) -> Option<Reply> {
        let grant = match relationship_state {
            RelationshipState::Active {
                relationship,
                fetch_grant,
            } => fetch_grant.filter(|grant| grant.relationship == relationship),
            RelationshipState::Inactive => None,
            RelationshipState::Blocked(relationship)
            | RelationshipState::Ended(relationship)
            | RelationshipState::Retired(relationship) => {
                self.retire(&relationship);
                None
            }
        };
        let Frame::FetchAsyncKey {
            request_id,
            device_id,
            profile,
            capability,
        } = frame
        else {
            return None;
        };
        let clock_ok = self.observe_time(now);
        let sealed_bundle = grant.and_then(|grant| {
            if !clock_ok
                || *device_id != self.device_id
                || *profile != PROFILE_V1
                || !CAPABILITY_LENGTH.contains(&capability.len())
            {
                return None;
            }
            let index = self.find(&sha256(&[capability]))?;
            let entry = &mut self.issued[index];
            if entry.used || entry.expires_at <= now || entry.relationship != grant.relationship {
                return None;
            }
            if !bundle_matches(grant.signed_bundle, device_id, *profile, now).unwrap_or(false) {
                return None;
            }
            entry.used = true;
            (grant.seal_to_requester)(grant.signed_bundle).filter(|bytes| !bytes.is_empty())
        });
        Some(match sealed_bundle {
            Some(sealed_bundle) => Reply::Bundle {
                request_id: *request_id,
                sealed_bundle,
            },
            None => Reply::unavailable(*request_id),
        })
    }
}

// Check the target and expiry in the locally signed bundle. The requester still verifies the signature and freshness
// against its pinned relationship state using the ordinary AsyncKeyBundle rules.
fn bundle_matches(
    signed_bundle: &[u8],
    device_id: &[u8; 16],
    profile: u64,
    now: u64,
) -> Result<bool, crate::crypto::Error> {
    let envelope = registry()
        .check("AsyncKeyBundle", signed_bundle, false)
        .map_err(crate::crypto::Error::Decode)?;
    let Some(Value::Bytes(body)) = envelope.get(1) else {
        return Ok(false);
    };
    let bundle = cbor::decode(body)?;
    Ok(bundle.get(2)?.b()? == device_id
        && bundle.get(5)?.u()? == profile
        && bundle.get(13)?.u()? > now)
}

/// How long a requester waits for one reply (ADR-0312). A late reply is refused like a forged one.
pub const REQUEST_TTL_S: u64 = 60;
/// Outstanding requests per device. A full table refuses a new request until one is answered or expires.
pub const MAX_PENDING: usize = 16;
/// Lifetime of the sealed reply's wrapper: the requester opens it at once, over a channel that is already open.
pub const REPLY_TTL_S: u64 = 300;

struct Pending {
    request_id: [u8; 16],
    relationship: ContactRef,
    expires_at: u64,
}

/// Device-local, volatile table of this device's outstanding `fetch_async_key` requests (ADR-0312). A reply is
/// accepted once, only for a request this device sent, to the same relationship, before it expires.
#[derive(Default)]
pub struct Requester {
    pending: Vec<Pending>,
}

impl Requester {
    /// Records a fresh request id. `false` when the table is full of live requests or the id is already pending.
    pub fn record(&mut self, request_id: [u8; 16], relationship: ContactRef, now: u64) -> bool {
        self.pending.retain(|p| p.expires_at > now);
        if self.pending.len() >= MAX_PENDING
            || self.pending.iter().any(|p| p.request_id == request_id)
        {
            return false;
        }
        self.pending.push(Pending {
            request_id,
            relationship,
            expires_at: now.saturating_add(REQUEST_TTL_S),
        });
        true
    }

    /// Takes the pending request out (a reply is used once, whatever it holds). `true` only for a live request of
    /// this relationship.
    pub fn take(&mut self, request_id: &[u8; 16], relationship: &ContactRef, now: u64) -> bool {
        let Some(index) = self
            .pending
            .iter()
            .position(|p| &p.request_id == request_id)
        else {
            return false;
        };
        let pending = self.pending.remove(index);
        &pending.relationship == relationship && pending.expires_at > now
    }

    /// Discards a retired relationship's outstanding requests.
    pub fn retire(&mut self, relationship: &ContactRef) {
        self.pending.retain(|p| &p.relationship != relationship);
    }
}

#[cfg(test)]
mod at_rest {
    use super::*;

    #[test]
    fn the_table_at_rest_holds_digests_only_and_belongs_to_one_device() {
        let mut r = Responder::new([1; 16]);
        r.issue([7; 16], &[9; 32], 100, 500).unwrap();
        r.issue([8; 16], &[3; 32], 100, 150).unwrap();
        let table = r.export(200);
        assert_eq!(table.entries.len(), 1, "an expired entry is left out");
        let json = serde_json::to_string(&table).unwrap();
        assert!(
            !json.contains(&crate::crypto::hex(&[9; 32])),
            "never the capability"
        );
        assert!(json.contains(&crate::crypto::hex(&sha256(&[&[9u8; 32]]))));

        let back = Responder::restore([1; 16], Some(&table), 200);
        assert_eq!(back.export(200), table);
        assert!(
            Responder::restore([2; 16], Some(&table), 200)
                .issued
                .is_empty(),
            "another device's table"
        );
        assert!(
            Responder::restore([1; 16], Some(&table), 500)
                .issued
                .is_empty(),
            "expired on load"
        );
    }
}
