# ADR-0436 — Report with the messages you pick

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** a local read of this device's own state (one Core query) and screens. No wire, storage or crypto change.
- **Implements:** [`EVIDENCE_AND_EXTERNAL_REPORTING.md`](../docs/architecture/safety/EVIDENCE_AND_EXTERNAL_REPORTING.md)
  sections 2 and 3, the report journey of the screen map, and `report-content` in
  [`ACTION_TO_CORE_INTENT_MAP.md`](../docs/architecture/ux/ACTION_TO_CORE_INTENT_MAP.md) (`BuildEvidencePackage`).
- **Builds on:** ADR-0017, ADR-0129 rule 11, ADR-0276 item 5, ADR-0295 (which attached nothing), ADR-0400, ADR-0404,
  ADR-0422.
- **Design sources read:** in full, `content_abuse_evidence`, `crypto_1to1`, `identity_control_recovery`,
  `metadata_privacy`, `ux_accessibility_personalization`, `client_endpoint_distribution` and `groups`, and ADR-0295. Read
  by summary: `time_ordering_events`, `discovery_first_contact`, `relay_reachability`. Not read: the constitution
  originals (digest only).

## Decision

1. **Where it starts.** "Report" in the bar that appears while messages are picked (one-to-one and group chats), and in
   the menu of one message from someone else. At most 30 messages from the screen; Core takes at most 100.
2. **Core scopes it.** A query (`GetEvidencePackage`) reads the same view the chat shows and returns only the picked
   messages, plus the chat's name and the account (and, in a group, device) identifiers of who wrote them. It does not
   hold the reporter's own identifiers, contacts, history, keys or reactions.
3. **What is left out.** View-once content, always. Disappearing messages, unless the person ticks to include them, with
   the warning that the saved copy will not disappear. A message whose retention this device cannot tell (restored from a
   backup), and the screen says so. Removed messages. Messages a member shared with a newcomer from before they joined
   (ADR-0431) cannot be picked.
4. **The person sees what goes in before it exists as a file**, may add their own words, and may include the files. Files
   are not included unless ticked, because fetching one can show its sender when it was fetched.
5. **OM sends nothing.** The person saves the file, or hands it to the device's share sheet where there is one. There is
   no abuse desk and no address in OM. The private form on GitHub (ADR-0295) stays as it was.
6. **What it claims.** Nothing is signed and nothing in OM lets someone else check who wrote a message, in either kind of
   chat, so every item says it is the reporter's own copy (`independently_verifiable: false`), and the file says so in
   words.
7. **Form.** One text file: readable first, then the same package as JSON
   ([`spec/protocol/evidence-package.logical.schema.json`](../spec/protocol/evidence-package.logical.schema.json)). Message text is indented, so a message cannot pass for a line of
   the report. Files are saved beside it.
8. **Blocking stays separate.** Reporting does not block anyone.

## Where did authority go?

Nowhere new. The person who holds a message already holds its words; this lets them choose which ones to copy out. No
server, moderator or project account receives anything.

## Not built

- Sending a report to a group's moderators, encrypted to them (ADR-0123).
- Signed or otherwise checkable evidence. Core does not keep what would be needed.
