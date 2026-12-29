# ADR-0431 — Earlier messages for new group members

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), each the narrower reading where the design leaves room, and the operator may change them. It makes no
  security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive. One new 1:1 lane event kind (27). `GroupHistoryBundle` (object type 31) is as frozen by ADR-0176.
- **Builds on:** [`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md) "Group history",
  [`ADR-0157`](ADR-0157-independent-review-remediation-extension-convergence-history-boundary-and-scheduled-send.md) (critical prefix, history bundle and
  scheduled send), [`ADR-0161`](ADR-0161-terminal-device-revocation-mutable-record-convergence-and-history-isolation.md),
  [`ADR-0176`](ADR-0176-v004-groups-wire-freeze.md) §2.5 and §3.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`,
  `discovery_first_contact`, `groups`, `identity_control_recovery`, `metadata_privacy`,
  `provider_deployment_supply_chain`, `relay_reachability`, `time_ordering_events` and
  `ux_accessibility_personalization`; `client_endpoint_distribution` by its summary; the constitution by its digest.

## Decision

1. **The setting.** A group keeps "new people see only new messages" (`history_policy` `since_join`) until someone who may
   change it turns on "Show them to new people" (`full_shared_history`). Turning it on asks first and is announced to
   everyone, as any loosening (ADR-0189 §3). The screens offer no `recent_window`; Core honors one set by another app.
2. **What is shared.** Only messages sent since this device saw sharing turned on (or joined a group that already shared),
   text and files. Never: deleted, removed by a moderator, unsent, disappearing, view-once, polls, or files sent
   directly without a stored copy. At most four bundles, the newest messages first.
3. **Who shares, and to whom.** The device that sent the invitation, over the 1:1 it has with the newcomer, after the Add
   is accepted. A person who was in the group before gets nothing. A join by group link, and an Add completed for a
   member's invitation on an admin's device, get nothing from the admin, who has no 1:1 to them for it.
4. **Carriage.** The bundle is encrypted as a blob in the sharer's store; its `attachment-ref` travels as 1:1 lane event
   kind 27 (`group.history_ref`, required capability `om.group.history.v1`).
5. **Admission.** ADR-0176 §3 in order, the signer also being neither revoked nor quarantined as this device knows the
   account, and the bundle arriving over the sharer's own 1:1. A refused bundle keeps nothing.
6. **On screen.** The items are an archive of their own above the chat, headed "Earlier messages from <sharer>", with
   "Not checked. Names and times are as they gave them." They are not replied to, reacted to, searched or counted.

## Where did authority go?

To the group's own setting, changed by whoever may change its security settings, and to the person who invited, who
could already copy what they hold. The newcomer's app checks who shared and nothing more about the words.

## Consequences

- Both sides need the update: an older app refuses kind 27, so an older sharer sends nothing and an older newcomer keeps
  nothing. A release note must say so.
- A delete or edit made after the bundle was sent does not reach the newcomer's copy.
- Nothing is shared if the inviter's device does not run within seven days of the Add.
