# Invite-first join: what exists, what is missing (Step 0, 2026-12-21)

**Status: stopped before building.** The sponsored starter mailbox is specified on paper but not built anywhere, and two of the
operator's decisions depart from audited text. Needs the operator's yes before Steps 1 to 3.

**Design sources read:** ADR-0102, ADR-0112, [`HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md`](../architecture/providers/HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md) sections 2 to 3.5 (+ the open-with-sponsorship
lines of section 7/8), [`2026-11-03-own-relay-onboarding-design-map.md`](2026-11-03-own-relay-onboarding-design-map.md) (all), [`spec/protocol/home-api.md`](../../spec/protocol/home-api.md) sections 2 to 3, [`spec/cddl/delivery.cddl`](../../spec/cddl/delivery.cddl)
(`SponsoredMailboxGrant`), [`spec/cddl/discovery.cddl`](../../spec/cddl/discovery.cddl) (Invite field 11), `infra/cloudflare-home/src/index.ts` and `capabilities.ts` (admission),
`apps/web/src/invite/pendingInvite.ts`. **Not read:** ADR-0130, ADR-0346/0350/0351/0352 and the update docs (Step 6), the constitution digest.

## What exists

- **Design (audited):** T0 sponsored starter mailbox. The invite carries an optional single-use `SponsorshipTicket` (Invite CDDL key 11); the invitee
  redeems it at the inviter's Home (`POST /v1/sponsorship/redeem`, `sponsor_cap`, returns a signed `SponsoredMailboxGrant`) and chats at once.
  Bounded quotas, `may_sponsor_further = false`, per-sponsor cap on concurrent guests, sponsor pays from its own budget, disclosed metadata
  exposure (`sponsor_sees_metadata`), graduation by normal RelaySet migration, a second non-sponsor route within a week (R-267).
- **Frozen wire:** `SponsoredMailboxGrant` (delivery.cddl, JSON schema, registries), Invite key 11.
- **UI text only:** `HomeObserverCode::SponsorSeesMetadata` (Core `api.rs`, `views.ts`) and its sentence in `en.ts` (~484). Nothing produces it for a real guest.
- **Moving a mailbox, keeping contacts:** built. RelaySet migration, route renewal (ADR-0346, 0350), rejoin (0351, 0352), and Settings "message delivery".
- **Invite token in the web app:** `#invite/<token>` is captured and held per tab (`pendingInvite.ts`, `inviteTokenFromFragment`).

## What is missing

1. **Relay:** no `/v1/sponsorship/redeem`, no ticket minting, no per-guest quota or expiry. A personal Beacon is owner-admission only
   (`OM_ADMISSION_REQUIRED`): a stranger cannot create a queue, so today an invitee cannot get a mailbox there at all.
2. **Core:** invites never carry a ticket; no redeem step; no way to create an account whose only route is a guest mailbox, and no hosted-guest state.
3. **Design silent:** how the owner mints, lists and revokes tickets and how guest quota/expiry is enforced (home-api has only `redeem`).
4. **Web/UI:** no join screen, no first-use clock, no bar, no send block.

## Where the operator's decisions depart from audited text

- **R-266** (sponsor cannot close a guest's mailbox for at least 30 days after revocation) vs a 7-day "abandoned guest" expiry. Expiry by `expires_at`
  is allowed with early warnings; closing at 7 days with undelivered mail needs the operator's explicit yes.
- **"Anyone may invite without limit"** vs the per-sponsor cap on concurrent guests (a free-tier Beacon fails closed). Invites can be unlimited; hosted guests cannot.
- **ADR-0130 rule 1 / HOME section 3.5 and 7:** a sponsored invite landing must offer a native app and two independent PWA origins, and the disclosure is shown
  at the decision point. A join screen with one "Join" button needs an ADR that says om.lonunjie.org is the only origin for now (the info icon keeps the disclosure).
- **R-267** (second, non-sponsor route in the first week): the "Finish setting up" bar at 1 hour covers it; needs saying.
- ADR-0112 does not itself say "start with Cloudflare"; that line is in the own-relay design map and the onboarding page. The new ADR supersedes the onboarding part.

## Does it need new crypto, let the inviter read content, or break the constitution?

No crypto: tickets are bearer capabilities, content stays end-to-end encrypted, the Beacon sees who/when only (already the audited disclosure).
It does need **provider-API design the audited text leaves open** (item 3), plus the departures above. By AGENTS rule 2 and 6 I stopped.

## Proposal

1. Operator confirms: (a) 7-day expiry with early warnings acceptable, or keep 30 days; (b) guest cap value (suggest 10 concurrent per Beacon);
   (c) the one-origin join screen departure.
2. Then: ADR (Step 1) with mint/list/revoke added to [`home-api.md`](../../spec/protocol/home-api.md); relay slice (ticket + redeem + quotas + expiry, tests); Core slice (ticket in invite,
   redeem, guest state, finish-setup migration); then web Steps 2, 3.
3. Independent of all this, safe to do now: Step 4 (landing), Step 5 (drop page 2), Step 6 research. They do not need the sponsored mailbox.
