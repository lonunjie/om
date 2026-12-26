// SPDX-License-Identifier: MPL-2.0
//! Online and last seen (ADR-0403). Core holds only the switch and says which routes it is about; the host asks and the
//! Beacon answers. Nothing is sent to the contact, stored about a contact or synced.

use super::*;
use crate::api::{PresenceRoute, PresenceView};
use std::collections::BTreeMap;

impl AppState {
    /// A normal choice at Recommended; the stronger levels keep it off (SECURITY_PRIVACY_PROFILES), as with receipts.
    pub(crate) fn presence_view(&self) -> PresenceView {
        let available = self.sends_receipts();
        let on = self.presence && available;
        let mut mailboxes = Vec::new();
        let mut contacts = BTreeMap::new();
        if on {
            // Only one-to-one chats in use: never our own devices, a blocked or closed contact, or a pending request.
            for (id, r) in self.relationships.iter().filter(|(_, r)| {
                r.state == RelState::Active && !r.blocked && r.peer_closed_at.is_none()
            }) {
                mailboxes.extend(
                    r.my_boxes
                        .iter()
                        .filter(|b| !b.closed && b.retired_at_ms.is_none() && !b.route.is_legacy())
                        .map(|b| b.mailbox.clone()),
                );
                let routes: Vec<PresenceRoute> = std::iter::once(&r.peer_relays)
                    .chain(r.multi.extra.values().map(|d| &d.relays))
                    .filter_map(|set| set.primary())
                    .filter(|e| !e.is_legacy())
                    .map(|e| PresenceRoute {
                        relay_uri: e.relay_uri.clone(),
                        capability: hex(&e.capability),
                    })
                    .collect();
                if !routes.is_empty() {
                    contacts.insert(id.clone(), routes);
                }
            }
        }
        PresenceView {
            on,
            available,
            mailboxes,
            contacts,
        }
    }
}

impl<R: CryptoRng + RngCore> Tx<'_, R> {
    /// The online-and-last-seen switch of this device. It cannot be turned on at the stronger levels.
    pub(super) fn set_presence(&mut self, on: bool) -> OutcomeClass {
        if on && !self.st.app.sends_receipts() {
            return OutcomeClass::Rejected {
                reason: RejectReason::PolicyDenied,
            };
        }
        self.st.app.presence = on;
        OutcomeClass::Committed
    }
}
