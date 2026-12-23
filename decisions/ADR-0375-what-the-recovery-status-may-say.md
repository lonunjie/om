# ADR-0375 — What the recovery status may say

- **Status:** Accepted for engineering. It applies ADR-0199 section 6 and ADR-0225; no frozen object, wire format or Home route changes.
- **Date:** 2026-12-24
- **Decided by:** the agent, within the job scope set by the operator: decide by the design and the constitution, never say "on" without evidence, and raise no false alarm.
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)). Local state, local view fields and local actions only.
- **Builds on:** ADR-0199, ADR-0205, ADR-0225, ADR-0226, ADR-0234, ADR-0374.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; the summaries of the neighbouring areas; ADR-0199, 0225 (from its decision on), 0234 and 0374. Not read: ADR-0200 to 0203, 0205, 0226 and 0239.

## Context

ADR-0199 section 6.6 says the status never reports "on" while the newest head has no acknowledged record. Core knew this. The recovery screen did not use it: it showed only "needs a new safety code", and otherwise the policy, so it could say "on" with no saved record.

A second main device raised a further question. Only the device that signed a change, or the steward, writes the record. A main device that does neither never has a write acknowledged. Core showed it "finishing setup" for a day and then "needs attention", although the record was there.

## Decision

### 1. "On" needs a verified record; a device that does not write reads it

The recovery screen says "on" only when Core reports `ready`. The other states have their own line. A saved code with no record on this device says that recovery needs a new safety code, because only a new code can start a record.

A main device that does not write for the current head reads the record from the Home. Every main device already holds the read capability in its kit (ADR-0199 section 6.4). It reads when it first sees the head and then at most once an hour, until it has seen a record for that head. After that it stops.

- **Ready** needs the same proof as a writer's compare-and-swap: this kit opens the record, its recovery epoch is the kit's, and its account states verify against the device's own chain, up to the current head.
- **Finishing setup** is shown while no read has answered, and for the first day after the change. The person owes no action.
- **Needs attention** is shown only when the change is at least a day old and the last finished read found no usable record for it. A device that cannot reach the Home is not alarmed: it has seen nothing wrong.

The read never writes, and it gives the device no writing role. Its cost is one more request about the same locator from another device of the account. The Home already sees each main device register the account's recovery inbox.
