# ADR-0294 — "Delete this identity": engineering build of AccountRetirement `user_closed` (delegated; additive)

- **Status:** Delegated design decision (additive). Built 2026-12-12.
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously.")
- **Scope:** signing and verifying `AccountRetirement` (object type 6) with `reason_class` `user_closed`, telling contacts and the person's other devices, what a contact does with it, the closed profile's refusals, the list of Home queues the host retires, and the "Delete this identity" action. Retirement as `moved` or `legacy` stays unbuilt.
- **Builds on:** ADR-0105 and [`ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY.md`](../docs/architecture/identity/ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY.md) §1–§3, ADR-0138 (the delta rule `retirement` → `parent_majority_or_recovery_vote`), ADR-0181 §8 (Core-issued confirmations), ADR-0229 §3 (retiring a queue at its Home), [`STORE_DISTRIBUTION_READINESS.md`](../docs/process/STORE_DISTRIBUTION_READINESS.md) (an in-app way to delete an identity).

## Design sources read

The design gate named eight domains: client_endpoint_distribution, crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events, ux_accessibility_personalization. Read in full: ADR-0105, ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY (§1–§3, §5–§6; §4 on legacy contacts was skimmed, as legacy is out of scope), [`spec/cddl/account.cddl`](../spec/cddl/account.cddl) (AccountRetirement), [`spec/protocol/account-retirement.logical.schema.json`](../spec/protocol/account-retirement.logical.schema.json), the type-6 entry of `om-object-types.json`, ACTION_TO_CORE_INTENT_MAP, and the code this change touches (`control.rs` authorize, sign and verify; the device-transition and account-update flows; ADR-0229 queue retirement in Core and the HTTP provider). Not read in full for this change: the other documents and ADRs the gate listed for relay_reachability, time_ordering_events, metadata_privacy, discovery_first_contact, client_endpoint_distribution and ux_accessibility_personalization. Nothing here changes their rules: no new wire on the delivery path beyond one optional field in an existing account update, no time in the signed object, and no new UI surface beyond one confirmed action.

## Context

The design defines retirement (ADR-0105) and says deletion is retirement with reason `user_closed`, plus a local wipe and a Home purge, but none of it was built. Stores require an in-app way to delete an account. Two questions were open: how to collect the parent majority when an account has more than one controller, and how the retirement reaches contacts.

## Decision

1. **Object.** `AccountRetirement` is built as the CDDL defines it, with `reason_class` 1 (`user_closed`) and `authorization_kind` 1 (parent constitutional rule) only. It is signed under `OM-ACCOUNT-RETIREMENT-SIG-v1`, role `controller`, and hashes under `OM-ACCOUNT-RETIREMENT-HASH-v1`. `effective_at` is left out: it is informational, no contact needs it, and it would tell them when the person left. A body with a successor, a farewell note, a contest window, extensions or another reason is refused by this build, never half read (`crates/om-core/src/retire.rs`).
2. **Verification.** A retirement counts only when it names the verifier's trusted head (`account_id` and `previous_state_hash`), every signature is a controller signature under a credential that head commits to, and those signers alone pass the verifier rule for the transition (`control::authorize` with the child marked retired), which for retirement is a parent majority.
3. **Only a device that alone holds the vote can close, for now.** `CloseIdentity` is accepted only when this device's own signature is a parent majority (a one-controller account, which is every account a person makes on one device and then links messaging devices to). An account with several controllers gets `Rejected(unsupported)`, as every transition that needs other controllers' signatures does today; Core has no signature-collection transport yet. A recovery vote (`authorization_kind` 2) is not offered. This is narrower than ADR-0105, not different from it.
4. **Confirmation.** `CloseIdentity` is a destructive intent (UI-11): it runs only with a Core-issued nonce for kind `CloseIdentity` and target the account's own AccountID in hex.
5. **Telling contacts.** The signed retirement rides as optional field 7 of the existing account update (`KIND_ACS_UPDATE`), next to the chain that ends at the head it names, to every active contact; a contact that could not be reached gets it with the usual dirty-head retry. The person's other devices get the same update over the sibling session and close too, after verifying it against their own head.
6. **What a contact does.** On a retirement that verifies against the head pinned for that contact, Core records when it saw it, drops the contact's delivery routes (and refuses any older RelaySet that would bring them back) and the held sends, and the conversation summary carries `closed`. Nothing more can be sent; history stays. A retirement that does not verify is ignored and never shown.
7. **The closed profile.** Every intent after a committed retirement is `Rejected(revoked)`. `ClosedIdentityQueues` lists every queue the identity holds at a Home (each 1:1 route not yet closed, and each Room route this device minted), with a request id derived from the mailbox so a retry repeats the same request. The host retires each with its admin capability (ADR-0229 §3) and then deletes the profile's vault on the device. Retiring a queue removes what waits in it; a contact who is offline when the retirement is sent sees their next messages fail.
8. **What the person is told.** The action says it can't be undone, that people they talked with keep their copies of the conversation, that contacts who are offline may only notice when their messages fail, and that a published address stops working.

## What stays open

- Closing an account with several controllers, which needs signature collection (shared with device revocation and controller change).
- `moved` (with a successor) and `legacy` retirements, and the contest window.
- Unpublishing a `name@domain` address at the domain's own well-known document: the Home invite is revoked with the queues, but a line the person added at their own domain stays until they remove it.

## Consequences

Engineering builds can close an identity from Settings. Core tests: `retire.rs` (round trip; a flipped byte, another head, a stranger's signature and an unsupported body are refused; one of two controllers is not enough, both are) and `tests/close_identity.rs` (a wrong confirmation is refused; the contact sees closed and cannot send; the closed profile refuses intents and lists its queues; a linked messaging device closes with the identity).
