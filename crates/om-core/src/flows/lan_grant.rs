// SPDX-License-Identifier: MPL-2.0
//! ADR-0321: the LAN key-fetch capability travels to the contact as a Core-local in-session payload (kind 21), the
//! contact holds it for a later LAN fetch, and a bundle fetched over the LAN starts a session like one fetched from the
//! Home. `scope-engines` only; a release build ignores kind 21 like any unknown kind.
use super::*;

pub(super) const KIND_LAN_FETCH_GRANT: u64 = 21;
const VERSION: u64 = 1;
/// The longest a grant may live (rule 2); the receiver allows the delivery clock skew on top (rule 3).
pub const MAX_GRANT_TTL_S: u64 = 7 * 24 * 60 * 60;
/// Grants held per relationship (rule 3).
pub const MAX_HELD: usize = 4;

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Sends `{0: 21, 1: 1, 2: capability, 3: expires_at}` to the relationship's current peer device on its session.
    /// `false` when it could not be encrypted to that device (no session, or the device is not eligible).
    pub(crate) fn send_lan_fetch_grant(
        &mut self,
        conv: &str,
        capability: &[u8; 32],
        expires_at: u64,
    ) -> bool {
        let live = self
            .st
            .app
            .relationships
            .get(conv)
            .is_some_and(|r| r.state == RelState::Active && !r.blocked && !r.multi.in_view);
        if !live {
            return false;
        }
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_LAN_FETCH_GRANT)),
            (1, V::U(VERSION)),
            (2, V::B(capability.to_vec())),
            (3, V::U(expires_at)),
        ]));
        self.send_control(
            conv,
            &payload,
            Purpose::DepositKeys {
                conversation_id: conv.to_string(),
            },
        )
    }

    /// Holds a grant from the relationship's current peer device (rule 3). A malformed payload is refused; one that
    /// is well formed but not for us to hold (another device, an inactive relationship) is consumed and ignored.
    pub(super) fn on_lan_fetch_grant(&mut self, conv: &str, sender: [u8; 16], p: &V) -> bool {
        let Ok(entries) = p.m() else {
            return false;
        };
        if entries.iter().map(|(k, _)| *k).ne(0..4) {
            return false;
        }
        let (Ok(VERSION), Ok(capability), Ok(expires_at)) = (
            p.get(1).and_then(V::u),
            p.get(2)
                .and_then(V::b)
                .map(|b| <[u8; 32]>::try_from(b).map_err(|_| ())),
            p.get(3).and_then(V::u),
        ) else {
            return false;
        };
        let Ok(capability) = capability else {
            return false;
        };
        let now = self.now_s();
        if expires_at <= now
            || expires_at
                > now
                    .saturating_add(MAX_GRANT_TTL_S)
                    .saturating_add(crypto::delivery::CLOCK_SKEW)
        {
            return false;
        }
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return true;
        };
        let (Some(canon_id), true) = (
            rel.canon_id.clone(),
            rel.state == RelState::Active
                && !rel.blocked
                && !rel.multi.in_view
                && hex(&sender) == rel.peer_device_id,
        ) else {
            return true;
        };
        let peer_device_id = rel.peer_device_id.clone();
        let held = self
            .st
            .app
            .lan_fetch_grants
            .entry(conv.to_string())
            .or_default();
        held.retain(|g| {
            g.expires_at > now && g.canon_id == canon_id && g.peer_device_id == peer_device_id
        });
        if held.iter().any(|g| g.capability == capability) {
            return true;
        }
        if held.len() >= MAX_HELD
            && let Some(i) = held
                .iter()
                .enumerate()
                .min_by_key(|(_, g)| g.expires_at)
                .map(|(i, _)| i)
        {
            held.remove(i);
        }
        held.push(LanFetchGrant {
            capability,
            expires_at,
            canon_id,
            peer_device_id,
        });
        true
    }

    /// Starts the session with the relationship's current peer device from a bundle fetched over the LAN (rule 5),
    /// through the same path as a bundle fetched from the Home. Only when this device has no session with it.
    /// `true` when a session now exists that this call started.
    pub(crate) fn lan_session_from_bundle(&mut self, conv: &str, bundle: Vec<u8>) -> bool {
        if !lan_needs_session(self.st, conv) {
            return false;
        }
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return false;
        };
        let dev = rel.peer_device_id.clone();
        let Ok(ik) = h32(&rel.peer_ik) else {
            return false;
        };
        self.on_device_keys(conv, &dev, vec![bundle]);
        self.st.device.as_ref().is_some_and(|d| d.has_session(&ik))
    }
}

/// Whether a LAN-fetched bundle would start a session for `conv` (ADR-0321 rule 5): the relationship is active, not
/// blocked and not in a multi-device view, and this device has no session with its current peer device. The host asks
/// this before it spends a held grant (ADR-0323 rule 3); it reveals nothing beyond that one yes or no.
pub(crate) fn lan_needs_session(st: &ProfileState, conv: &str) -> bool {
    let Some(rel) = st.app.relationships.get(conv) else {
        return false;
    };
    if rel.state != RelState::Active || rel.blocked || rel.multi.in_view {
        return false;
    }
    let Ok(ik) = h32(&rel.peer_ik) else {
        return false;
    };
    st.device.as_ref().is_some_and(|d| !d.has_session(&ik))
}

/// Takes the held grant for `conv` that expires first (rule 4), dropping expired grants and any bound to an earlier
/// canonical id or peer device. The grant is removed whatever the fetch then does.
pub(crate) fn take_lan_fetch_grant(
    st: &mut ProfileState,
    conv: &str,
    now: u64,
) -> Option<[u8; 32]> {
    let rel = st.app.relationships.get(conv)?;
    let live = rel.state == RelState::Active && !rel.blocked;
    let (canon_id, peer_device_id) = (rel.canon_id.clone()?, rel.peer_device_id.clone());
    let held = st.app.lan_fetch_grants.get_mut(conv)?;
    held.retain(|g| {
        live && g.expires_at > now && g.canon_id == canon_id && g.peer_device_id == peer_device_id
    });
    let i = held
        .iter()
        .enumerate()
        .min_by_key(|(_, g)| g.expires_at)
        .map(|(i, _)| i);
    let grant = i.map(|i| held.remove(i).capability);
    if held.is_empty() {
        st.app.lan_fetch_grants.remove(conv);
    }
    grant
}
