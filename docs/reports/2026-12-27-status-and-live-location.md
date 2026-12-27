# Status and live location: not built, the design puts both after V1

**Question for the operator:** should both stay out of the first release, as the design says?

**Answered the same day:** "Build them." Both are built under
[ADR-0405](../../decisions/ADR-0405-status-and-live-location.md). The text below is what was asked at the time.

## Design sources read
[`messenger_baseline.md`](../design-digests/messenger_baseline.md) (summary) and the first-release matrix of
[`MESSENGER_BASELINE_V1.md`](../architecture/events/MESSENGER_BASELINE_V1.md), with the matching lines of ADR-0148 and
[`RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md`](../process/RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md).
Not read: the rest of those documents, the constitution originals and the threat model.

## What the design says
- **Status (stories):** "Later capability". Not required for messenger completeness, and it should not force
  social-network semantics into Core. The release-waves page puts stories outside V1 entirely.
- **Live location:** "Later capability". It first needs threat modeling of continuous disclosure, expiry and
  background access.

The task was to build both and record the choices as ADRs. An ADR made by delegation cannot change audited design
([`AGENTS.md`](../../AGENTS.md), "Design gate" point 6), so nothing was built.

## What exists today
Sharing a location once is V1 and built ("Share your location", `om.location-card.v1`).

One gap seen while checking, from code only and not tried on a phone: the Android host turns WebView geolocation off
(`MainActivity.java`), while the shared screen still offers "Share your location".

## Recommendation
Keep both out of the first release.
- A web app cannot read the location while it is closed, so live location in the PWA would stop when OM is left.
- Status needs its own design first: who sees it, how it expires, and what sending it to every contact costs on a
  free account.

If the operator wants either one in the first release, the next step is a design and threat model for the operator to
accept, then the code.
