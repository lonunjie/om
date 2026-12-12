# ADR-0295 — "Report" beside Block, and blocking a pending message request (delegated; additive)

- **Status:** Delegated design decision (additive). Built 2026-12-12.
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously.")
- **Scope:** a Report action on a message request and in a contact's details, what it sends (nothing), and `BlockPerson` for a sender whose request is still pending.
- **Builds on:** ADR-0017 (reports disclose only what the reporter selects; no global moderator), ADR-0181 (first contact and Core-issued confirmations), the `block-person` and `report-content` rows of [`ACTION_TO_CORE_INTENT_MAP.md`](../docs/architecture/ux/ACTION_TO_CORE_INTENT_MAP.md), [`BETA_PRIVACY_NOTICE.md`](../docs/process/BETA_PRIVACY_NOTICE.md) (the private report form and the draft abuse procedure), [`STORE_DISTRIBUTION_READINESS.md`](../docs/process/STORE_DISTRIBUTION_READINESS.md) (stores want report and block).

## Design sources read

The design gate named eight domains for the whole change (the Core files map to all of them): client_endpoint_distribution, crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events, ux_accessibility_personalization. Read in full: ADR-0017, BETA_PRIVACY_NOTICE, ACTION_TO_CORE_INTENT_MAP, MULTI_IDENTITY_AND_PROFILE_ISOLATION, and the code this change touches (the `BlockPerson` flow, the message-request intake, `MessageRequest` and `ContactDetail`). Read in part: the reporting lines of PRODUCT_AND_UX_PRINCIPLES, RECONCILED_INTERACTION_MODEL and MESSENGER_BASELINE_V1. Not read in full for this change: the other documents and ADRs the gate listed for those domains. Nothing here adds wire, crypto, delivery or time behaviour; the Core change only removes a pending introduction and drops a later request from the same intro key, and the only new UI is one contextual action in two places.

## Context

Stores ask that people can report and block. Block existed only on a message request, and in Core it reached only relationships: a sender whose request is pending has an introduction record, not a relationship, so `BlockPerson` on them returned `Rejected(not_found)` and the request stayed. The design's `report-content` row is `BuildEvidencePackage` plus a report adapter; no evidence package is built.

## Decision

1. **Blocking a pending sender.** When `BlockPerson` (local scope) names a person with no relationship but with a pending introduction, Core removes the introduction and records the requester's intro key in `blocked_requesters`. A later request signed by that intro key, at a reusable address, is dropped silently before it becomes an introduction. A single-use invite was already used by that request.
2. **Report on a message request.** Beside Block, "Report" asks once, then blocks through the same confirmed `BlockPerson`, and only after Core commits shows a plain link to the distribution's private report form. The link opens on the person's own press, so nothing is sent automatically.
3. **Nothing from the chat goes with a report.** OM fills in no field and attaches nothing: end-to-end encryption means the reporter chooses what to share (ADR-0017). This is the external-report adapter with an empty selection; `BuildEvidencePackage` stays unbuilt.
4. **Report in a contact's details.** The same form is linked from a contact's details, without blocking, because OM has no way yet to unblock an established contact and blocking one would be permanent. The hint says it does not block.
5. **The form is the host's.** `ConversationServices.reportForm` carries the address; the shared UI shows Report only when a host supplies one. The web app passes the private GitHub form named in the beta privacy notice.

## What stays open

- `BuildEvidencePackage`: a reporter-selected set of messages, exported for the report.
- Block and unblock for an established contact.
- The abuse procedure itself needs counsel (PR-001).
