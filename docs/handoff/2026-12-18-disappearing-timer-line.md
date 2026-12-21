# Disappearing timer line, 2026-12-18

Picked because it was the next "not yet" of ADR-0318 in [`2026-12-12-features.md`](2026-12-12-features.md) (step 3, "a timer changed line in the
chat"), it needed nothing from the owner, and without it a 1:1 chat gave no sign in the conversation itself that its
messages had started or stopped disappearing. The Room follow-ups in the newest handoffs (wasm Shell tests, the stale-read
archive edge) need the batched run or are rare edges.

Design sources read: ADR-0318 (whole), the "Expiry" section of [`EVENT_MODEL.md`](../architecture/events/EVENT_MODEL.md), [`DISAPPEARING_MESSAGES_AND_RETENTION.md`](../architecture/storage/DISAPPEARING_MESSAGES_AND_RETENTION.md)
(whole), the disappearing row of [`MESSENGER_BASELINE_V1.md`](../architecture/events/MESSENGER_BASELINE_V1.md). Not read: the other documents `design_gate.py needs` lists
for the client, crypto_1to1, discovery, identity, metadata, relay, time and UX domains.

## Done

- Core: a stored message keeps `timer_s` (ADR-0318 rule 3), set on send, on receipt and from our other devices; the
  timeline item carries `timerS`. Older stored messages fall back to deletion time less send time, snapped.
  Test: `crates/om-core/tests/chat_disappearing.rs` (`each_message_says_the_timer_it_implies_on_both_sides`).
- UI: `timerChangeAt` and a centred line before the first message whose timer differs ("From here, messages disappear
  after 1 hour." / "no longer disappear."). Harness sets `timerS` on sends while a timer is on.
  Test: `packages/om-ui/src/conversations/disappearing.test.tsx`.
- ADR-0318 amendment of 2026-12-18.

## Still open

- A wasm Shell run that the line shows between two real Cores (batched pre-release run).
- ~~Disappearing Rooms~~ done 2026-12-21 (ADR-0318 amendment "Rooms"): senders set `expiry` from the Room timer,
  receivers bound it by receipt plus the timer, Core sweeps and keeps tombstones, the Room page has the picker and the
  chat line names who changed it. A two-real-Cores wasm Shell run of it joins the batched pre-release run.
- A line for a local change no message has carried yet (the top banner covers it today).
