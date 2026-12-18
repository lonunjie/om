// SPDX-License-Identifier: MPL-2.0
//! ADR-0336: a 1:1 message's sealed envelope also crosses an open same-Wi-Fi channel. The bytes are exactly the
//! `SealedDeliveryEnvelope` the Home would carry (ADR-0158 section 5: "normal 1:1 LAN delivery carries an ordinary
//! `SealedDeliveryEnvelope`"), so the receiver opens them on the ordinary path: delivery key by opaque id, route binding,
//! replay record, inner session. A copy that later arrives from the Home is the same wrapper and is taken once.
//! `scope-engines` only.
use super::*;

/// The largest wrapper the ordinary path opens; the transport refuses anything bigger first.
pub const MAX_ENVELOPE: usize = 140_000;
/// Envelopes handed to one channel per call, so a long offline queue cannot flood it.
pub const MAX_BATCH: usize = 64;

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Takes one envelope that arrived on the channel the host opened for `conv`. Only a wrapper addressed to one of this
    /// device's established delivery keys for that relationship reaches the ordinary path; anything else (another device's
    /// copy, a bootstrap wrapper, junk) is dropped without counting a delivery failure, since the channel is not a route
    /// the relationship published. Answers whether it was handed to the ordinary path.
    pub(crate) fn lan_session_envelope(&mut self, conv: &str, wrapper: &[u8]) -> bool {
        if wrapper.len() > MAX_ENVELOPE
            || registry()
                .check("SealedDeliveryEnvelope", wrapper, false)
                .is_err()
        {
            return false;
        }
        let Ok(v) = cbor::decode(wrapper) else {
            return false;
        };
        let Ok(Ok(key_id)) = v.get(3).and_then(|x| x.b()).map(<[u8; 16]>::try_from) else {
            return false;
        };
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return false;
        };
        if rel.state != RelState::Active || rel.blocked {
            return false;
        }
        if !rel
            .my_delivery
            .iter()
            .any(|k| hb(&k.public.key_id).is_ok_and(|b| b == key_id))
        {
            return false;
        }
        self.expire_stale();
        self.on_session_envelope(conv, wrapper);
        self.maintain_prekeys();
        true
    }
}
