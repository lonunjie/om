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

### 2. A refused write is tried again, and the person can ask

A Home can refuse a write for good, for example by its own policy. ADR-0199 section 6.6 asks for "needs attention" after 24 hours "with a retry", and neither a retry nor an action existed: the write stayed refused until the account changed.

The refused write now goes again once a day: the same bytes, request id and precondition. When the status is "needs attention" the recovery screen offers "Try again" (the local intent `RetryRecoveryRecord`). It sends the refused write at once. On a device that does not write, it reads the record at once. A write that is still waiting for the network is not doubled.

### 3. Over the size limit: the least recently active contacts go first, then "too large"

ADR-0199 section 3 gives the order. Core left contacts out in the order of its own table, did not mark a snapshot cut at 256 contacts as cut, and said nothing when the record still did not fit.

A contact's activity is its newest message, or the time it was added. A sender's clock cannot make a chat newer than the present. The entries keep their usual order in the record, so while every contact fits, a message alone does not cause a new write that a Home could see. Evidence is never cut.

When the evidence alone is over the limit, or the Home answers that the record is too large, Core writes nothing for that head and reports the new local state `too_large`. The screen says that recovery information is too large to save. Trying the same record again cannot succeed, so no retry is offered; the next account change is a new attempt.

**Known limit.** Core uses the format's own limit, not a smaller one a Home may advertise. With such a Home it does not leave out more contacts to fit; it says "too large".

### 4. Maximum Privacy says that reconnecting is limited

ADR-0225 section 4.3 asks for a status line at Maximum Privacy, where the record is saved without contacts. The line was missing. Core now reports `reconnection_limited` when this device keeps a record and the level is Maximum Privacy, and the recovery screen shows it next to the main line. "On" still speaks for the account itself.

The design's words end with "until a new safety code and relationship code are made". The relationship code is not built, so the line does not mention or promise it. It says that the person may need to add contacts again. It also does not say that contacts were never saved: an older record can hold them until the next write replaces it.

## Amendment 2026-12-24: a refresh that is too large

Section 3 stops writing for a head whose record is too large. It did not consider a refresh. There a verified record of the same head is already saved, so stopping made the status wrong and, with no account change, let the Home drop the record after its 400 days.

- A refresh that is too large does not change the status. The saved record still proves "on".
- The ordinary schedule of ADR-0199 section 6.3 goes on: a new attempt after a change of contacts, at most once a day, or after 90 quiet days.
- When 90 days have passed since the first such refusal and no write was accepted since, the status is `too_large`. Attempts go on, and an accepted one ends it. On a device in regular use, the saved record then still has about seven months.

A head with no saved record is treated as before.

## Amendment 2026-12-24: a conflict is settled by reading the record

Core stops writing when the last acknowledged record names an account state that is not in the device's own chain. Writing against it could overwrite another writer's record. Nothing ended that stop: "Try again" sent and read nothing, and an account change did not help either.

The device now reads the record, once a day or when the person asks, and decides by what it can verify itself:

- **A record of its own chain, for the current state or a later one:** it counts, as in section 1.
- **An older record of its own chain:** it becomes the acknowledged one, and the usual schedule replaces it by compare-and-swap.
- **No record:** writing starts again from nothing. If a record appears in between, the Home refuses the write and Core reads that record.
- **A record that does not verify:** the conflict stays, the status is "needs attention", and nothing is written over it. Only a new safety code, which keeps its record elsewhere, ends this.

No check is weaker than before: every record is verified as for a refused compare-and-swap (ADR-0199 section 6).
