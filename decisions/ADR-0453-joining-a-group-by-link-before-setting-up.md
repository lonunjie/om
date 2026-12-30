# ADR-0453 — Joining a group by link before setting up, on the sharer's Beacon (operator decision)

- **Status:** Accepted (operator decision of 2026-12-30: "Go with your picks", the pick being to let people join on the inviter's Beacon first, using its guest places). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Decided by:** the operator; written by an AI session at the operator's direction.
- **Amends:** ADR-0373 (a new person sets up a delivery service before asking to join), ADR-0354 (guest passes travel in contact invites only).
- **Builds on:** ADR-0354 (guest places and their limits), ADR-0206 (moving Beacons).

## Context

A person who opened a group link without OM had to make their own Beacon first. A contact invite already lets them start
on the inviter's Beacon and finish later.

## Decision

1. **Passes ride behind the group link.** The shared web link becomes `…/#group/<token>~p1.p2.p3.p4.p5`, the passes
   ordinary guest passes. They are added only when the device sharing the link has as its main Beacon the link's first
   delivery service, so in practice only the person who made the link. The `om:group/` form, the frozen wire and Core's
   reading of a link are unchanged; a link without passes behaves as before.
2. **The pool.** Once a device has shown a group link of its own, it keeps 5 group passes, valid up to 14 days; one with
   under 7 days left is replaced. They are made only then, because open passes are limited (32) and invites share the
   limit. The link may first appear without them for a moment. A Beacon
   does not say which pass a guest used, so for each guest who has joined, one new pass goes to the front. Each copy of
   the link tries its passes in turn.
3. **Before setup.** A person with no OM who opens such a link sees "Join <group>", types a name and is a guest on the
   sharer's Beacon (ADR-0354), then gets the usual "Ask to join" sheet. "Set up on my own instead" stays. The screen
   says that until setup is finished, messages go through the sharer's delivery service, which sees who and when and
   never the words. The group name shown there is the link's own claim, cleaned of control and direction characters.
4. **Admission to the group is unchanged.** A guest place is not membership: under `admin_approval` an admin still says
   yes.
5. **Moving to their own Beacon moves group routes too.** Leaving a delivery service now replaces every Room route there,
   as after a member is removed: a new route on a remaining service, told to the Room, and the old one retired
   (ADR-0346). Before this, a moved guest's group routes stayed on the inviter's Beacon, which refuses them.

## Amendment, 2026-12-30: places for people nobody lets in (operator: "Build it")

6. **A group-link place lasts a day unless the person is let in.** Group passes are minted `unapproved`. A day after
   redemption such a place no longer counts against the 10, and can make nothing new, unless the owner's device has said the
   person was let in. The owner's device says so for every member of its groups whose mailbox is on its Beacon, whenever it
   next runs, whoever approved them.
7. **Turning someone down frees their place at once,** when the Beacon's owner is the one who says no (another admin's no
   stays on that admin's device, ADR-0373; the place then lapses after the day).
8. **How the Beacon knows which place:** the request to join already carries the mailbox the asker receives at, with a
   deposit capability for it. The owner's device shows that capability to its own Beacon, which checks it against the
   mailbox and finds the guest who made it. The Beacon learns only that its owner let that mailbox's guest in or turned them
   down; no account or name, and no new field travels between people. A wrong or made-up capability changes nothing.
9. **Nothing is closed by either rule.** The mailbox keeps taking and giving messages for the rest of the 30-day grant, so
   the person is not told, and a later yes (another admin's, or after the day) restores the place. Turning down never ends a
   place already kept. The daily limit of 5 new guests is not given back.
10. **Older versions:** an older Beacon ignores `unapproved` and gives 30 days; links made by an older app carry ordinary
    passes.

## What strangers with a link can do

- Take a guest place on the sharer's Beacon without being known to them: up to 5 per copy of the link, more over time as
  the link is copied again, within the Beacon's caps of 10 guests at a time and 5 a day. The place counts for a day, and
  for 30 days once they are let into a group (amendment below); their mailbox works for the 30 days either way.
- Within a place: 12 resources, 64 waiting messages, 1 MiB in total, 133 KB each, kept 7 days; no files of their own and
  no closed-app alerts. All of it counts against the owner's free Cloudflare allowance.
- In a group set to `open`, get into the group as before (ADR-0373), now without setting up first.
- Ending the link does not cancel passes already shared: they lapse within 14 days. The owner sees guests in Settings >
  Your Beacon and can remove them.
- A crowd can use up the places, so that the owner's own invitees find none until places free up.

## Limits and not done

- A group whose welcome or change messages pass 133 KB may not let a guest in until they set up. The group size at which
  that happens has not been measured.
- A copy of the link shared by another member, or a link made earlier and copied elsewhere, carries no passes or old ones;
  the person then sets up first.
- A person who already uses OM ignores the passes.
- Not tried on real devices or a live Beacon.
