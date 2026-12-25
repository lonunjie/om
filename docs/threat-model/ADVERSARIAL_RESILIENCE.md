# How OM withstands hostile parties

Added 2026-12-25. It extends the [master threat model](README.md) with availability and abuse: what an adversary can do to a person
who runs their own Beacon, what stops it today, and what is still to build. It makes no security claim: OM is not independently
audited.

Each protection is marked **built** (in the code), **designed** (decided, not built or not traced in the build), **proposed** (new
here, not yet decided) or **none**. Nothing here has been tested by attacking a live Beacon.

## 1. The one fact that shapes the rest

A Beacon on a free plan has a daily request allowance **per provider account**, and every request that reaches its front door counts,
including refused ones. Anyone who knows the address can spend it, with no key and no identity. A flood of a few requests a second is
small beside what a provider's automatic attack protection looks for. Code inside the Beacon can protect its storage, its secrets and
the owner's share of the day against OM clients, but **it cannot stop a request being counted**. Availability under a targeted flood
therefore comes from being able to leave, to have a second way in, or to filter before the Beacon.

## 2. Adversaries, effects and protections

| # | Hostile act | Effect | Protection today | Still needed |
|---|---|---|---|---|
| 1 | Flood a known Beacon address (A-flood) | Allowance spent; Beacon silent until the daily reset | Senders keep what they could not deliver and try again (**designed**; not tested against a day-long outage). Backup Beacon and "Move to a different Beacon" (**built**, untested under flood) | R1, R2, R3 |
| 2 | Send valid but useless deposits (a contact or group member turned hostile) | Allowance and queue room spent | Queue item and byte quotas, typed `quota` (**built**). Capabilities per relationship, revocable (**designed**, INVITES §9) | R4 |
| 3 | A blocked contact keeps sending | Their events are dropped on the device, but the requests still arrive and count | Block (**built**, ADR-0319, local only) | R4 |
| 4 | Flood contact requests | Request queue fills, legitimate newcomers wait | Ticket shape, expiry, use count, payload and queue limits, per-service rate charged only for real tickets (**built**). Referral tokens, stronger admission under attack (**designed**) | R5 |
| 5 | Abuse account recovery (guess, or flood requests and vetoes) | Noise, or a veto slot taken | Home-wide and per-inbox buckets, 3 requests per inbox per day (**built**) | — |
| 6 | A hostile guest, or many of them | Host's Beacon allowance spent | Caps on passes, guests and device admissions; the owner can remove a guest (**built**) | R6 |
| 7 | A hostile group member or modified client | Flood of messages, fake calls, false clocks | Signed membership and authority, removal, pause, limits and block (**built**, ADR-0371); one call per device and a bounded clock (ADR-0383 and the group clock fix) | Slow mode binds only honest clients; say so |
| 8 | Send many identities | New names to contact someone | A new identity has no capability: it needs an invitation or a public link (**built**) | R5 |
| 9 | Publish or harvest a public invite or group link | Strangers learn the address, enabling #1 | Links expire and can be revoked (**built**) | R7 |
| 10 | Run a hostile Beacon or server | Lies, withholds, records timing and addresses; can flood others as in #1 | Content is end-to-end encrypted and authorization does not come from a Beacon (**built**). A hostile Beacon spends no allowance of yours unless it sends to you | — |
| 11 | The provider itself suspends accounts or changes the free plan | Many Beacons stop at once | Backup delivery service (**built**). A second reference provider (**designed**) | R8 |
| 12 | Make someone's device or contact list leak the new address after a move | The flood follows | None | R7 |

The daily shedding ladder (ADR-0356) holds back extras, then photos and files, as the allowance runs low, so the owner's essential
work lasts longest. It protects against heavy honest use. It does **not** protect against a flood, which is counted before it is held.

## 3. What to build, in order

All **proposed** unless a line says otherwise. Constitution P-09 applies: one plain action, no settings a person has to understand.

- **R1. Notice and move.** When the usage meter shows an abnormal rate of refused or unknown requests, say so plainly and offer
  "Move to a new address": a new Beacon, the move that exists, then delete the old one. Deleting it is part of the action, because a
  request to a Beacon that no longer exists spends nothing. The allowance already spent that day is not returned, so moving within
  the same account helps only from the next reset; say that. First part **built** ([ADR-0391](../../decisions/ADR-0391-unusually-busy-beacon-and-the-move.md)): the app says "unusually busy" from the
  day's figures and opens the existing move; counting refused requests and deleting the old Beacon are not built.
- **R2. A second way in.** A backup Beacon stays a choice in Settings (built), on any service or account the person already has. OM
  does not prompt anyone to open a second account at the same provider (operator, 2026-12-25). Two Beacons in one account share one
  allowance, so they do not protect against a flood. A backup's address stays out of public and group links.
- **R3. Filter before the Beacon.** Optional custom domain with a per-source rate limit in front of the Beacon, `workers.dev` off.
  Refused requests then never reach the Beacon. It needs a domain, helps little against many sources, and must stay optional.
- **R4. Cutting someone off is Block, then Move (decided 2026-12-25; no new action).** A blocked contact is left out of address
  updates (`carries_control`, read in the code; a test is still wanted), so after a move they do not learn the new address. It holds
  only if the block is on each of the person's devices, since blocks are not synced, and if they share no group: a group member
  gets that group's route. Revoking the deposit capability was rejected: the Beacon has no id to revoke one relationship's
  capability, retiring the mailbox is noticed and may not be reversible, and refused requests would still count.
- **R5. Tighten first contact under attack.** Turn on the designed ladder (INVITES §6): contacts and referrals only, then proof of
  work. Ordinary people should never see it.
- **R6. Guest budget.** A share of the day's allowance per guest, so one guest cannot spend the host's.
- **R7. Find and contain a leak.** Fresh links after a move; a warning before posting a link publicly; when the source is unknown,
  tell contacts the new address in batches, so a new flood points at the batch that leaked it.
- **R8. A second reference provider**, and a drill that moves a real person there.
- **R9. An address that cannot be guessed.** **Built** (ADR-0390) for Beacons made with the Cloudflare sign-in: the name ends
  in a long random part. It protects against guessing, not against anyone who holds a link. Older Beacons (`om-relay`, or
  `om-relay-2` to `-9`) keep their names, which the account name gives away.
- **R10. A signpost for those who missed a move: dropped (2026-12-25).** It gives no protection: a hostile contact could read
  their own entry, and a stranger learns nothing either way. A move already leaves the new address waiting at each contact's
  Beacon, so it would help only in rare missed cases, at the cost of another public file and its metadata.

Invitations are best shared privately: a public link gives a stranger the address. Say so where a public or group link is made.
Nothing on a free provider address can be filtered before the Beacon counts the request.

## 4. What no design here gives

Protection from a large distributed flood against a free address; anonymity from a global observer; recovery of what a hostile
contact already received; and availability when the person's only provider account is taken away. Say these plainly rather than
implying otherwise.

## 5. Checks to add

Flood a test Beacon past its allowance and confirm senders keep and later deliver; move under flood; block a sender and measure what
still arrives; fill the request queue and confirm an invited newcomer is still admitted.
