# Status and live location threat model

- **Decision:** ADR-0405. **Threats:** T-189 to T-195 in [`threat_register.jsonl`](../../machine/threat_register.jsonl).

## What is new

A one-shot location tells where someone was once. A live location tells where they are now, again and again, so it can show a home, a route and when nobody is there. A status says the same thing to several people at once. Both add messages to the other person's Beacon.

## Who to worry about

| Adversary | What they try | What holds | What does not |
|---|---|---|---|
| Someone close who holds the phone for a moment (T-189) | Starts a share to themselves to follow the person | It ends by itself after at most 8 hours; a notice with Stop stays on screen while it runs; it stops being sent when OM is closed | Nothing stops it being started again by whoever holds the unlocked phone; an app lock is the control (R-167) |
| The person it was shared with (T-190) | Keeps every point to build a history, or keeps watching after it ends | An OM app keeps only the newest point and shows none after the end; the sender picks the time | A changed app, a screenshot or a second device can keep everything seen while it ran. The only protection is that the person chose who sees it |
| A hostile sender (T-191) | A forged far-future end, or a point that differs from the text an older app shows | A receiver bounds the end; a point shows only with its exact `geo:` token in the text; a critical flag is refused | A sender can lie about where they are |
| The sender's own forgetfulness (T-192) | Believes sharing stopped, or believes it runs while the app is closed | Fixed time limit; the notice; plain words that it shares only while OM is open; the receiver sees how old the point is | A phone left open on a desk shares that desk |
| The Beacon (T-193) | Learns from the steady pattern of quiet deposits that someone is being followed | Content and place are encrypted; moves are sent only when the place changes | Timing and count of quiet deposits show that something repeats, and when it stops |
| A status author or recipient (T-194) | Uses status to learn who else is in someone's contacts, or who has looked | Each copy is its own message; no views, receipts or counts | A recipient can show the text to anyone |
| Cost on a free account (T-195) | Many shares or statuses spend the other person's allowance | A move is at most about one a minute and only on movement; quiet deposits are held from 80% (ADR-0356) | An 8-hour share is still up to about 480 deposits |

## Platform access

The web app asks for location only when the person presses to share, and reads it only while the app is on screen and a share runs. No background permission is requested. A native shell that could read it in the background would need a new decision.

## Verification

`crates/om-core/tests/chat_live_status.rs` (limits, one message, no earlier points kept, quiet moves, an older Beacon, stop, expiry, status kept out of the chat and its timer).
