# ADR-0457 — Ask again for a missed group photo

- **Status:** Accepted. The work was assigned by the operator's task list; the choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim.
- **Date:** 2026-12-30
- **Class:** additive. The frozen group wire is unchanged. One new Core-local application payload inside the group
  (kind 31).
- **Builds on:** [`ADR-0437`](ADR-0437-group-photo-sent-inside-the-group.md), which left no way to ask for a missed
  picture.

## Decision

1. **The ask.** A device that lacks the picture the group's state names asks inside the group's encryption,
   `{0: 31, 1: 1, 2: avatar_ref}`.
2. **One device at a time.** It asks one device of the group, the next one each time: first ten minutes after noticing,
   then hourly for the first three asks, then daily. It stops when the picture arrives or the group names another.
3. **The answer.** A device of the group answers with the picture (ADR-0437 decision 3) only when the ask names the
   photo the group shows and it holds it, and at most once an hour for each asking device. The asker keeps it under
   ADR-0437 decision 5, so the answer gives the sender no power.
4. **Not included.** Asking several devices at once, and a button for it.

## Where did authority go?

Nowhere. The device asked learns that the asker lacks the picture. The Beacon sees one more small sealed message for
each ask, and one more sealed message for each answer.

## Consequences

- A device that runs an older build neither asks nor answers; the next device is asked instead.
- A group where nobody holds the picture costs one small message a day from each device that lacks it, until the photo
  changes.
