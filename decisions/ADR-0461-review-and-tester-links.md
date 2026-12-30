# ADR-0461 — Review and tester links, on a Beacon kept for review (operator decision)

- **Status:** Accepted. The operator asked for it and approved building it; the choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim.
- **Date:** 2026-12-30
- **Class:** additive. One optional Home feature, `om.review.links.v1`, off unless a deployment sets `OM_REVIEW=1`.
  No wire object changes, and a Beacon without the setting behaves as before.
- **Builds on:** [`ADR-0354`](ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) (guests) and
  [`ADR-0377`](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) (device admissions).

## Context

A store reviewer, or a tester, has to try OM without setting anything up, from a link that works again and again. A
guest pass cannot do it: it is single use, and a guest gets no file storage, push or call relay.

## Decision

1. **A review Beacon.** The feature is for a Beacon kept only for review and testing, not for anyone's own Beacon.
2. **Links.** The holder of the Beacon's main secret makes, lists and revokes links, on a page the Beacon serves at
   `/review`. The token is after `#`; the Beacon keeps only its hash.
3. **Testers.** Each account made from a link has its own admission secret, made on the device. It has the guest's queue
   quotas, 24 resources, file storage, push and call relay leases, and nothing of the owner's.
4. **Limits.** An account lasts 7 days. At a link's limit of live accounts the oldest ends, so the link keeps working.
5. **Ending keeps the floor.** Removal, revocation and expiry end an account at once: it creates nothing more. What it
   made closes after the 30 days a guest's does (R-266, ADR-0130 rule 9). Tester accounts are not an exception.
6. **The protocol is** [`home-api.md`](../spec/protocol/home-api.md) section 12.
7. **A link alone does nothing** (added 2026-12-31). Whoever writes a test link chooses the Beacon it names, so a
   crafted one could put a new user on a stranger's Beacon. The app first shows a small screen saying that this makes
   throwaway test accounts, with "Start test" and "Not now". Nothing is sent to the Beacon and no account or Beacon
   address is saved until the person presses "Start test"; until then the link is held for this tab only. A new account
   after one has ended is asked for the same way.

## Where did authority go?

To the review Beacon's owner, who decides who may make a test account there and can end it. A tester is a guest of that
Beacon: its owner sees what a Beacon sees (queue use, sizes, times) and reads nothing. The Beacon learns, per account,
which link made it. It learns no name. Nothing changes on any other Beacon, and the owner of a review Beacon gets no
power over a person who does not use a link.

## Consequences

- Anyone who holds a link can make accounts and use the review Beacon's free allowance. Revoking the link stops new
  ones; the allowance is a hard stop, not a charge.
- "Removed at once" means the account stops working for new things at once. Its mailboxes take deposits for 30 more days,
  and files it stored stay until their retention ends.
- An ended account stops counting against the limit while its data is still held, so a busy link holds more data than
  its limit of live accounts suggests.
- Calls, channels and groups are not part of what a tester is given to make; calls between testers are not tested.
