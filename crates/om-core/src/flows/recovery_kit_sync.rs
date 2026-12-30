// SPDX-License-Identifier: MPL-2.0
//! Handing the recovery kit to another main device (ADR-0232, ADR-0237, ADR-0451). The sender owes it until an
//! acknowledgement; the receiver stores it only when the account's committed recovery policy signed its place. A kit
//! gives access to the record and the recovery inbox, never a vote or a recovery signature.

use super::*;
use crate::recovery::{RecoveryPolicy, STATE_ON};
pub(super) use crate::recovery_record::{KIND_RECOVERY_KIT, KIND_RECOVERY_KIT_ACK};
use crate::recovery_record::{
    KitTransfer, admit_delivered_kit, kit_ack_binding, kit_transfer_digest,
};
use crate::state::KitDebt;

const FIRST_RETRY_MS: u64 = 10_000;
const MAX_RETRY_MS: u64 = 6 * 60 * 60 * 1000;

/// What this device can hand over now.
struct Delivery {
    epoch: u64,
    commitment: [u8; 32],
    policy: Vec<u8>,
    kit: zeroize::Zeroizing<Vec<u8>>,
    digest: [u8; 32],
}

fn main_device(head: &Acs, id: &[u8; 16]) -> bool {
    head.control.contains(id) && !head.quarantined.contains(id) && !head.revoked.contains(id)
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The head, this device and the other main devices. `None` unless this device is a main device of an unforked
    /// account.
    fn kit_peers(&self) -> Option<(Acs, [u8; 16], Vec<[u8; 16]>)> {
        if !self.st.app.acs_forks.is_empty() {
            return None;
        }
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if !main_device(&head, &me) {
            return None;
        }
        let peers = head
            .control
            .iter()
            .filter(|d| **d != me && main_device(&head, d))
            .copied()
            .collect();
        Some((head, me, peers))
    }

    /// The state that brought in the committed recovery policy carries a recovery signature. Such a policy has no
    /// certified kit: the used code, and the record keys derived from it, may be held by earlier devices.
    fn policy_installed_by_recovery(&self, commitment: [u8; 32]) -> bool {
        for signed in self.st.app.acs_chain.iter().rev() {
            let Ok(signed) = unhex(signed) else {
                return true;
            };
            let Some(state) = ceremony::chain_head(&signed) else {
                return true;
            };
            if state.recovery_commitment != Some(commitment) {
                return false;
            }
            if control::has_recovery_signature(&signed) {
                return true;
            }
        }
        false
    }

    fn kit_delivery(&self, head: &Acs) -> Option<Delivery> {
        let app = &self.st.app;
        if !app.recovery_key_saved
            || app.recovery_writer.paused_for_exclusion
            || app.recovery_writer.recovered_with_sheet
        {
            return None;
        }
        let policy = unhex(app.recovery_policy.as_deref()?).ok()?;
        let parsed = RecoveryPolicy::from_body(&policy).ok()?;
        let commitment = head.recovery_commitment?;
        if parsed.hash() != commitment
            || parsed.state != STATE_ON
            || self.policy_installed_by_recovery(commitment)
        {
            return None;
        }
        let kit = zeroize::Zeroizing::new(unhex(app.recovery_kit.as_deref()?).ok()?);
        let held = admit_delivered_kit(&head.account_id, &parsed, &kit).ok()?;
        let digest = kit_transfer_digest(&head.account_id, held.epoch, &commitment, &kit);
        Some(Delivery {
            epoch: held.epoch,
            commitment,
            policy,
            kit,
            digest,
        })
    }

    pub(crate) fn recovery_kit_tick(&mut self) {
        let found = self.kit_peers();
        let delivery = found
            .as_ref()
            .and_then(|(head, ..)| self.kit_delivery(head));
        let peers: Vec<String> = found
            .as_ref()
            .map(|(_, _, peers)| peers.iter().map(|d| hex(d)).collect())
            .unwrap_or_default();
        // A queued copy is withdrawn once its target is no longer a main device, or there is nothing to hand over.
        let sending = delivery.is_some();
        self.st.app.outbox.retain(|e| match &e.purpose {
            Purpose::DepositRecoveryKit { device_id, .. } => sending && peers.contains(device_id),
            _ => true,
        });
        let Some((head, me, targets)) = found else {
            return;
        };
        // A debt ends when its target stops being a main device (ADR-0232 section 4).
        self.st
            .app
            .recovery_kit_debts
            .retain(|d, _| peers.contains(d));
        let Some(delivery) = delivery else {
            return;
        };
        let now = self.now_ms;
        let digest = hex(&delivery.digest);
        for target in targets {
            let id = hex(&target);
            let debt = match self.st.app.recovery_kit_debts.get(&id) {
                Some(debt) if debt.digest == digest => debt.clone(),
                _ => KitDebt {
                    digest: digest.clone(),
                    transfer_id: hex(&self.rand16()),
                    created_ms: now,
                    tries: 0,
                    next_ms: now,
                    acked: false,
                },
            };
            if debt.acked || now < debt.next_ms {
                self.st.app.recovery_kit_debts.insert(id, debt);
                continue;
            }
            let Some(transfer_id) = unhex(&debt.transfer_id)
                .ok()
                .and_then(|t| <[u8; 16]>::try_from(t).ok())
            else {
                continue;
            };
            let transfer = KitTransfer {
                transfer_id,
                account_id: head.account_id,
                from: me,
                to: target,
                epoch: delivery.epoch,
                commitment: delivery.commitment,
                digest: delivery.digest,
            };
            let payload =
                zeroize::Zeroizing::new(transfer.send_message(&delivery.kit, &delivery.policy));
            // One queued copy per target.
            self.st.app.outbox.retain(|e| {
                !matches!(&e.purpose, Purpose::DepositRecoveryKit { device_id, .. } if *device_id == id)
            });
            let sent = self.send_recovery_kit_message(&id, &payload);
            let mut debt = debt;
            if sent {
                debt.tries = debt.tries.saturating_add(1);
            }
            let wait = FIRST_RETRY_MS
                .saturating_mul(1 << debt.tries.min(16))
                .min(MAX_RETRY_MS);
            debt.next_ms = now.saturating_add(wait);
            self.st.app.recovery_kit_debts.insert(id, debt);
        }
    }

    fn send_recovery_kit_message(&mut self, dev: &str, payload: &[u8]) -> bool {
        self.deliver_sibling_as(dev, payload, |conversation_id| {
            Purpose::DepositRecoveryKit {
                conversation_id,
                device_id: dev.to_string(),
            }
        })
    }

    /// A kit from another main device. Anything that does not check out changes nothing and is not acknowledged.
    pub(super) fn on_recovery_kit(&mut self, sender: [u8; 16], p: &V) {
        let Some((head, me, peers)) = self.kit_peers() else {
            return;
        };
        let (Some(t), Ok(kit), Ok(policy_body)) = (
            KitTransfer::from_message(p),
            p.get(9).and_then(|x| x.b()),
            p.get(10).and_then(|x| x.b()),
        ) else {
            return;
        };
        let KitTransfer {
            account_id: account,
            epoch,
            commitment,
            digest,
            ..
        } = t;
        if !peers.contains(&sender)
            || t.from != sender
            || t.to != me
            || account != head.account_id
            || head.recovery_commitment != Some(commitment)
            || self.policy_installed_by_recovery(commitment)
        {
            return;
        }
        let Ok(policy) = RecoveryPolicy::from_body(policy_body) else {
            return;
        };
        if policy.hash() != commitment
            || policy.state != STATE_ON
            || policy.epoch() != epoch
            || kit_transfer_digest(&account, epoch, &commitment, kit) != digest
        {
            return;
        }
        let Ok(parsed) = admit_delivered_kit(&account, &policy, kit) else {
            return;
        };
        let held = self
            .st
            .app
            .recovery_kit
            .as_deref()
            .and_then(|k| unhex(k).ok());
        if held.as_deref() != Some(kit) {
            // Two certified kits for one policy cannot both be honest. Anything else held is older.
            if held
                .as_deref()
                .is_some_and(|k| admit_delivered_kit(&account, &policy, k).is_ok())
            {
                return;
            }
            self.retire_recovery_inbox();
            self.discard_recovery_puts();
            self.st.app.recovery_writer = RecoveryWriter::default();
            self.st.app.recovery_policy = Some(hex(policy_body));
            self.st.app.recovery_kit = Some(hex(kit).into());
            self.st.app.relationship_code = parsed.snapshot_key.is_some();
        }
        self.st.app.recovery_key_saved = true;
        self.st.app.recovery_writer.enabled = true;
        let ack = t.ack_message();
        self.send_recovery_kit_message(&hex(&sender), &ack);
    }

    pub(super) fn on_recovery_kit_ack(&mut self, sender: [u8; 16], p: &V) {
        let Some((head, me, peers)) = self.kit_peers() else {
            return;
        };
        let Some(t) = KitTransfer::from_message(p) else {
            return;
        };
        if !peers.contains(&sender)
            || t.from != sender
            || t.to != me
            || head.recovery_commitment != Some(t.commitment)
        {
            return;
        }
        let Some(delivery) = self.kit_delivery(&head) else {
            return;
        };
        let Some(debt) = self.st.app.recovery_kit_debts.get_mut(&hex(&sender)) else {
            return;
        };
        let (Ok(owed), Ok(owed_id)) = (unhex(&debt.digest), unhex(&debt.transfer_id)) else {
            return;
        };
        let (Ok(owed), Ok(owed_id)) = (
            <[u8; 32]>::try_from(owed.as_slice()),
            <[u8; 16]>::try_from(owed_id.as_slice()),
        ) else {
            return;
        };
        if kit_ack_binding(
            &t.account_id,
            &me,
            &sender,
            t.epoch,
            &t.digest,
            &t.transfer_id,
        ) != kit_ack_binding(
            &head.account_id,
            &me,
            &sender,
            delivery.epoch,
            &owed,
            &owed_id,
        ) {
            return;
        }
        debt.acked = true;
        let dev = hex(&sender);
        self.st.app.outbox.retain(|e| {
            !matches!(&e.purpose, Purpose::DepositRecoveryKit { device_id, .. } if *device_id == dev)
        });
    }
}
