# Design summary: time_ordering_events

<!-- sources: e49e3ab7efcf86032912546926b3dbe6da94405796609128e07f18a848471fca -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the originals when you change an event kind, its materialization, encoding or expiry.

## Time is not authority
- No wall clock, HLC or provider time authorizes anything; control chains and epochs do. [TIME_AND_EXPIRY_SEMANTICS §1. Time is not authority; TIME_AND_EXPIRY_SEMANTICS §5. Security state]
- Every time field names its clock class before wire freeze. A security-critical waiting time uses a persisted monotonic lower bound that clock jumps never speed up, except the bounded web-verifier gap credit (held to the verifier's own Beacon clock where it has one). [TIME_AND_EXPIRY_SEMANTICS §2. Clock classes; TIME_AND_EXPIRY_SEMANTICS §6. Freeze requirement]
- A ban or restriction ends only by a committed lift, never by a clock. [TIME_AND_EXPIRY_SEMANTICS §6. Freeze requirement]

## Events
- Small immutable vocabulary plus local views. Edits, reactions, deletes, receipts are new events. Control state is not chat content; typing is never durable; mute, drafts, archive, bookmarks, search are local. [EVENT_MODEL §Decision summary; EVENT_MODEL §Local-only state]
- Order is `(physical_ms, counter, endpoint, EventID)`, endpoint equal to the authenticated one; shared registers order by `(sending epoch, EventClock)`; receivers never clamp by their own clock. [ADR-0121 §Decision]
- Authorize at the sending epoch. Duplicate EventID with different payload rejects all; a missing target is held, never shown. Result must not depend on delivery order. [ADR-0121 §Decision; EVENT_MODEL §Gate-B exit criterion]
- Only the author edits (while still allowed to post); a moderator uses `moderation.redact`. Delete never promises remote erasure. [EVENT_MODEL §`message.edit`; EVENT_MODEL §`moderation.redact`]
- `reply_to` and thread root stay in the same conversation; a forward is a new message without source ids or mentions; it may carry the first writer's display name. [EVENT_MODEL §`message.create`; EVENT_MODEL §Forwarding is new authorship; ADR-0442 §Decision]
- Envelope cap 64 KiB canonical; media is external. [EVENT_MODEL §Size/resource limits]

## Extending
- Unknown optional data is ignored; unknown required feature shows a placeholder; extensions gain no authority. New body fields go in a named extension beside a W0-valid body or a new kind. [EVENT_MODEL §Extension model; EVENT_MODEL §2026-09-22 engineering refinement]
- New critical extensions use the `om.critical.` prefix, and an unknown one is critical whatever the flag says. [ADR-0157 §Decisions]
- Signed and hashed objects are strict deterministic CBOR with domain separation and bounded decoding; never sign JSON. [CANONICAL_ENCODING §OM-CBOR-v1 constraints]

## Expiry and scheduling
- Delete at `min(expiry, receipt + expires_after)`; nothing extends `expiry`; content arriving expired is never shown; no backup brings it back. [EVENT_MODEL §Expiry; ADR-0318 §Decision]
- A scheduled message is only local intent until sent: no pre-made ciphertext, recipients or epoch; dropped if eligibility is lost. [MESSENGER_BASELINE_V1 §Scheduled messages; ADR-0157 §Decisions]

## Roles and topics
- Capabilities are the authority, roles are bundles; restrictions beat grants; nobody grants beyond their ceiling; only registry capability ids. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Capability model; SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Delegation ceiling prevents self-escalation]
- Threads and topics are organization inside one Room, not new rooms or groups. [ADR-0087]
