# ADR-0433 — Block from the chat list, a block follows you to your other devices, and a lost chat says so

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them.
- **Date:** 2026-12-28
- **Class:** one more item on the account-private channel between one account's own devices (ADR-0429), a local view flag
  and screens. No wire format another person reads changes.
- **Builds what was left open by:** ADR-0319 (blocking from the chat list; syncing a block) and ADR-0352 (telling the
  person that a chat is lost before they type).
- **Amends:** ADR-0429 section 1: a block of a contact also follows the person.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; the
  summaries of `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Decision

1. **The chat's row offers Block and Unblock** in the menu it already has. Block asks once, as in the contact's details.
2. **A block follows the person.** It is one more causal register on the ADR-0429 channel, named by the contact's
   AccountID, so it covers every chat a device holds with that account. A block and an unblock made without seeing each
   other leave the contact blocked, until a later write that saw both. A device that has not yet taken a chat does not
   take one with a blocked account.
3. **A blocked chat still carries what is only between the person's own devices** (the block itself included), because
   it may be the only way between them. Nothing on it reaches the contact.
4. **A lost chat says so.** When every route and delivery key for the contact has ended (ADR-0352), the message box gives
   way to one line and "New invite". A chat that has not learned any key yet, a closed one and one in account recovery
   are not called lost.

## What others can learn

- The contact: nothing. Blocking is still not told.
- The person's own Beacon sees one small quiet deposit between their devices after a block or unblock. It cannot read it.

## Not covered

- A blocked message request (no account is known yet) and a chat not yet bound stay blocked on their own device.
- A block made before this build follows only once it is made again (no migration; the operator is the only user).
- A block is not in a backup (ADR-0149).
- Not tried: syncing through a blocked chat that is the only way between two devices for longer than a delivery key
  lasts (90 days).
