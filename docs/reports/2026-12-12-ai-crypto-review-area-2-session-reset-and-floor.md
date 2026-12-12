# AI crypto review, area 2: session reset and the 1:1 security floor

AI crypto review · 2026-12-12 · area 2 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

### Read in full

- [AGENTS.md](../../AGENTS.md)
- The six domains the design gate names for `flows.rs`, `crypto/` and the session tests (crypto_1to1,
  discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events): all
  their documents, read in full for area 1 the same day ([area 1 report](2026-12-12-ai-crypto-review-area-1-one-to-one.md)).
- ADR-0120 (session manager rules K1 to K11 and the floor rule), ADR-0285 (authenticated session reset and re-send),
  ADR-0289 (the floor in the history backup).

### Required sources not read in full

The other domain ADRs the design gate lists. Their rules were taken from the documents above and the code. Both fixes
below only make the code do what ADR-0120 rule 2, ADR-0285 and ADR-0289 already say.

## Code reviewed

`crates/om-core/src/flows/reset.rs` (all), the reset and floor branches of `process_inner` in `flows.rs`,
`crypto/ratchet.rs` `receive_key`, the session selection in `crypto/store.rs` `decrypt_context`, the event dedupe in
`on_event`, and the floor fields of `backup.rs` (body key 7, `apply_import`).

## Findings

| ID | Severity | Status | Summary |
|---|---|---|---|
| F2-1 | Low now, medium once a second 1:1 profile exists | Fixed | The floor was not checked for a relationship that is still being set up, so a restored floor never applied where ADR-0289 says it must |
| F2-2 | Low | Fixed | A late copy of a message already decrypted was reported as lost, so the sender dropped a working session and spent the reporter's one-time prekeys |
| F2-3 | Note | Open | The floor check compares the floor with the build's only generation, not with the incoming session's profile |
| F2-4 | Note | Open | A refusal below the floor in a relationship still being set up is silent, short of ADR-0120 rule 2 |
| F2-5 | Note | Accepted | A reset hands over a reporter-chosen service address for the key fetch |

### F2-1: the floor skipped relationships still being set up

**Attack or failure.** `process_inner` checked the floor only for a "reportable" sender, which requires the
relationship to be Active. A relationship started again by invitation is still Establishing when the inviter's first
session (the Hello, which starts the session) arrives. That is exactly the case ADR-0289 item 5 keeps the restored
floor for. So the restored floor never applied there, and the first session was accepted at any generation. With one
1:1 profile today, nothing lower exists to accept, so this is latent. Once a second profile ships, a peer (or anyone
able to make a peer's client offer the old profile) could start the renewed relationship below the floor, which is
the downgrade the floor exists to stop.

**Affected.** `crates/om-core/src/flows.rs` (`process_inner`), ADR-0285 section 6, ADR-0289 item 5, ADR-0120 rule 2.

**Fix.** The floor is now checked for every initiation from a device the held head lists, in every relationship
state. A reportable device still gets the signed reset (reason 4); anything else below the floor is refused.
Test: `tests/session_reset.rs` `a_restored_floor_holds_for_a_relationship_started_again_by_invitation`, which fails
without the fix (the relationship became active) and passes with it, with a control run that shows the same steps
activate the relationship when no floor is restored.

### F2-2: a late duplicate made the sender drop a working session

**Attack or failure.** The reporter forgets inner envelopes after 256 (`seen_envelopes`). A second copy of an envelope
it already decrypted, under a wrapper it has not seen, then reached the ratchet, which derived the next key, failed the
AEAD and returned `DecryptFailed`. That is a reportable reason, so the reporter sent a reset. The sender found the copy
on its current session, so it dropped that working session, fetched the reporter's key bundle (spending a one-time
EC and PQ prekey) and re-sent a message that had already arrived (the receiver's EventID dedupe hid the duplicate).

Second copies are normal: a sender re-wraps an envelope when a deposit times out, and redundant routes carry one copy
each. The reporter's own Home sees every wrapper, so a malicious or compromised Home could accept a deposit, answer
with an error so the sender retries, hold the second wrapper back past 256 envelopes and then deliver it. Each time it
does, the two devices lose their session and the reporter loses a one-time prekey. Repeated, that drains one-time
prekeys toward the last-resort key, which weakens forward secrecy for later first messages. Nothing is decrypted or
forged, so the severity is low.

**Affected.** `crates/om-core/src/crypto/ratchet.rs` (`receive_key`), `crates/om-core/src/flows.rs`
(`process_inner`), ADR-0285 section 2.

**Fix.** `receive_key` now returns a new `Error::OldMessage` for a position already passed on the current receiving
chain that has no saved key, before deriving anything. `process_inner` treats it like the inner-envelope dedupe: the
state is left untouched, the wrapper is handled, and no reset is sent. A duplicate first message (one that still
carries the session-start prefix) takes the same path. The one cost: a genuinely late message whose saved key was
evicted from the current chain is no longer asked for again. Eviction takes earlier chains first (F1-2), so this needs
more than the whole store's worth of gaps on one chain. Tests: `tests/ratchet_hardening.rs`
`a_copy_of_an_already_decrypted_message_is_an_old_message`; the self-test check
`replay_to_existing_session_rejected_state_unchanged` now expects `OldMessage`.

### F2-3 (note): the floor check reads the build's generation

`check_floor` compares the floor with the generation of the only 1:1 profile this build speaks, not with the profile
of the incoming initiation. That is correct while there is one profile. The change that adds a second 1:1 profile must
make the check read the initiation's own profile, before any secret work, and add a test that a lower-profile
initiation is refused while a higher one is admitted.

### F2-4 (note): a refusal during setup is silent

ADR-0120 rule 2 says a receiver that refuses a session below the floor sends an authenticated reject naming the
message. ADR-0285 sends resets only in an Active relationship, so after F2-1 a below-floor first session in a
relationship still being set up is refused without a reset, and the inviter sees nothing. This fails closed, but
silently. Making it visible needs a small design change (a reset, or a plain "this contact's app needs an update"
state, in a relationship still being set up). It only matters once a second profile exists.

### F2-5 (accepted): the reset names the fetch service

A reset carries the address of the service that holds the reporter's key bundle, and the sender fetches from it. A
contact can name any address, so it can learn when and from where the sender fetches. A contact already chooses the
Home that the sender deposits into and fetches from at first contact, so this adds no new exposure. Accepted as is.

## Checks run

`cargo test --workspace` and `cargo clippy --workspace --all-targets -D warnings` pass. `make check` passes. The full
`make verify` (Node 24, TLC 1.7.4) was run on the tree before these fixes; its model-checking stage ran out of disk
part way, so it is being run again.
