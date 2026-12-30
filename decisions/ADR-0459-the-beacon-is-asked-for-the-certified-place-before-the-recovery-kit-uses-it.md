# ADR-0459 — The Beacon is asked for the certified place before the recovery kit uses it

- **Status:** Accepted (delegated; it builds what [ADR-0237](ADR-0237-recoverykit-place-binding-signed-by-the-recovery-method-and-current-policy-carriage.md) section 2 already requires and closes the first departure of [ADR-0451](ADR-0451-the-recovery-kit-reaches-another-main-device-reviewed-by-ai.md)). It makes no security claim, and no independent review has taken place.
- **Date:** 2026-12-30
- **Scope:** `core_kernel` and `provider_reference`. No frozen object, signature or Home endpoint changes.

## What is built

1. Core names the kit's certified scope in every record write and every recovery inbox registration, as it already does for a record read and delete.
2. Before either call the host reads the Home's `ProviderCapabilities` with no credential. Unless the Home advertises `om.recovery.store.v1` with exactly that `recovery_scope_id`, nothing else is sent: no locator, capability, owner admission, inbox identifier or record.
3. A definite mismatch answers `unsupported`. The staged write is kept and tried again once a day or when the person asks, and the recovery status shows "needs attention". A Home that cannot be reached stays an ordinary retry. A mismatch is never reported as a moved ETag, so Core does not try to reconcile with a record of another place.
4. The answer is not cached. Writes and registrations are rare, so the cost is one extra request for each.

## What it does not do

- Draining and acknowledging the inbox, and posting a veto, are not checked again. The inbox capability goes only to an address that passed the check at registration, or, for a veto, to the kit's own address. A veto is never held back by a capabilities answer.
- The document is not signed by the Home. HTTPS authenticates it, so whoever controls the address can copy the advertised scope. The check stops mistakes and a replaced or reset Home, not a hostile holder of the address.

## Replacing the safety code with two main devices: built, switched off

The vote of a second main device (operation 3 of the controller exchange) follows [ADR-0227](ADR-0227-safety-code-replacement-quorum-kit-delivery-to-main-devices-and-the-retired-code-promise.md) section 2 and ADR-0231, ADR-0236, ADR-0240 and ADR-0244. It is compiled only with the Core feature `recovery-replace-quorum`, which a `production` build refuses. Every shipped build still answers "needs your other main device". **This ADR does not open the gate:** those ADRs ask for a specialist sign-off that expressly accepts or rejects the candidate hash in the private link, and neither they nor the author may enable it alone.

- Order: stage, confirm the code is stored, offer, signed preflight, compare the digits, the other device's vote, the origin's vote, adopt. The staged code survives a cancelled or expired exchange and is dropped when the parent changes.
- Only the anchored-parent mode of ADR-0244 is built. The parent must equal the one held, byte for byte. Predecessor re-verification and the optional evidence of ADR-0245 are not built, and a preflight that carries key 11 is refused.
- Accounts where one other vote is not enough (four or more main devices) are still refused.
- The two reserved signature labels and the CDDL are registered when the gate opens, as ADR-0236 says. No screen exists yet; the view carries what the screen of ADR-0231 section 4 needs, and the waiting time before and after.
- Core is tested against the goldens `CC3A-01`, `CC3A-02` and `CC3B-01`, made earlier by the Python encoder. The old-code test of ADR-0227 section 4 item 4 and a lost final reply are not tested yet for this path.

## Where did authority go?

Nowhere. The answer can only stop a use of the place; it never changes the place, the kit or the account.
