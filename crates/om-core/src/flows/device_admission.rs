// SPDX-License-Identifier: MPL-2.0
//! One Beacon for one person's devices (ADR-0377). A linked device uses an admission secret it made itself; its link
//! request carries only the hash. Approving has the Beacon admit that hash first and signs the device into the account
//! only then. The account's verified head decides how long the admission lives: once it no longer lists the device,
//! the Beacon is asked to end it, and asked again until it has.

use super::*;

/// The wait before the Beacon is asked again after it refused to end an admission (this device's own secret may have
/// been replaced). A Beacon that cannot be reached is retried by the outbox itself.
const ASK_AGAIN_MS: u64 = 6 * 60 * 60 * 1000;

/// A hash as the host gives it: 64 lowercase hex digits.
pub(super) fn parse_hash(h: &str) -> Option<[u8; 32]> {
    h.bytes()
        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        .then(|| h32(h).ok())?
}

impl<R: CryptoRng + RngCore> Tx<'_, R> {
    /// The approval waits for the Beacon: `true` when it was asked, `false` when the request brought no hash (the new
    /// device has a Beacon of its own, or this one admits anyone).
    pub(super) fn admit_before_approval(
        &mut self,
        op: &OperationId,
        request_id: &str,
    ) -> Result<bool, RejectReason> {
        let now = self.now_ms;
        let Some(offer) = self.st.app.link_offers.values().find(|o| {
            o.state == LinkState::AwaitingApproval
                && o.expires_at > now
                && o.request
                    .as_ref()
                    .is_some_and(|r| r.request_id == request_id)
        }) else {
            return Ok(false); // the approval itself says why not
        };
        let Some(req) = offer
            .request
            .as_ref()
            .filter(|r| !r.admission_hash.is_empty())
        else {
            return Ok(false);
        };
        let relay_uri = offer.a_route.relay_uri.clone();
        let (device_id, hash) = (req.device_id.clone(), req.admission_hash.clone());
        // Only an active control device approves; asked before anything reaches the Beacon.
        let me = self.st.device.as_ref().map(|d| d.device_id);
        let may = self.acs_head().is_some_and(|(head, ..)| {
            me.is_some_and(|m| head.control.contains(&m) && !head.quarantined.contains(&m))
        });
        if !may {
            return Err(RejectReason::Unauthorized);
        }
        if self.st.app.device_admissions.contains_key(&device_id) {
            return Err(RejectReason::Conflict); // already being approved
        }
        let admission_hash = unhex(&hash).map_err(|_| RejectReason::Invalid)?;
        self.st.app.device_admissions.insert(
            device_id.clone(),
            DeviceAdmission {
                hash,
                relay_uri: relay_uri.clone(),
                state: AdmissionState::Asking,
                ask_after_ms: 0,
            },
        );
        self.enqueue(
            NetCall::AdmitDevice {
                relay_uri,
                admission_hash,
            },
            Purpose::AdmitDevice {
                operation_id: op.clone(),
                request_id: request_id.to_string(),
                device_id,
            },
        );
        Ok(true)
    }

    /// The Beacon admitted the new device: approve it now. If that is no longer possible the admission is taken back.
    pub(super) fn device_admitted(&mut self, op: &str, request_id: &str, device_id: &str) {
        if let Some(a) = self.st.app.device_admissions.get_mut(device_id) {
            a.state = AdmissionState::Live;
        }
        let outcome = self.approve_now(request_id);
        self.set_outcome(&op.to_string(), outcome);
        self.reconcile_device_admissions();
    }

    /// The Beacon refused: nothing was admitted and the account is unchanged. The request stays open, so the person can
    /// put it right and approve again, or say no.
    pub(super) fn device_admission_refused(
        &mut self,
        op: &str,
        device_id: &str,
        reason: RejectReason,
    ) {
        self.st.app.device_admissions.remove(device_id);
        let reason = match reason {
            // No such feature: the Beacon is older than this app, and has to be updated first.
            RejectReason::NotFound => RejectReason::BeaconTooOld,
            // This device shares the Beacon itself: only the one that set it up can admit another.
            RejectReason::Unauthorized => RejectReason::NotBeaconOwner,
            r => r,
        };
        self.set_outcome(&op.to_string(), OutcomeClass::Rejected { reason });
    }

    /// Ends the admission of every device the verified head does not list. A suspended device keeps its own: it may
    /// come back. Run with the other per-tick reconciliations.
    pub(super) fn reconcile_device_admissions(&mut self) {
        if self.st.app.device_admissions.is_empty() {
            return;
        }
        let Some((head, ..)) = self.acs_head() else {
            return;
        };
        let now = self.now_ms;
        let gone: Vec<(String, String, String)> = self
            .st
            .app
            .device_admissions
            .iter()
            .filter(|(_, a)| a.state == AdmissionState::Live && a.ask_after_ms <= now)
            .filter(|(id, _)| {
                h16(id).map_or(true, |d| {
                    head.revoked.contains(&d)
                        || !(head.control.contains(&d)
                            || head.messaging.contains(&d)
                            || head.quarantined.contains(&d))
                })
            })
            .map(|(id, a)| (id.clone(), a.hash.clone(), a.relay_uri.clone()))
            .collect();
        for (device_id, hash, relay_uri) in gone {
            let Ok(admission_hash) = unhex(&hash) else {
                self.st.app.device_admissions.remove(&device_id);
                continue;
            };
            if let Some(a) = self.st.app.device_admissions.get_mut(&device_id) {
                a.state = AdmissionState::Ending;
            }
            self.enqueue(
                NetCall::RemoveDeviceAdmission {
                    relay_uri,
                    admission_hash,
                },
                Purpose::RemoveDeviceAdmission { device_id },
            );
        }
    }

    /// The Beacon answered a removal: done (also when it holds no such admission), or refused and asked again later.
    pub(super) fn device_admission_ended(&mut self, device_id: &str, done: bool) {
        if done {
            self.st.app.device_admissions.remove(device_id);
        } else if let Some(a) = self.st.app.device_admissions.get_mut(device_id) {
            a.state = AdmissionState::Live;
            a.ask_after_ms = self.now_ms + ASK_AGAIN_MS;
        }
    }
}
