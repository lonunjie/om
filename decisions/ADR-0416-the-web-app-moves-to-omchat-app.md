# ADR-0416: The web app moves to omchat.app

- **Status:** Accepted (operator direction, 2026-12-28: "we are moving from om.lonunjie.org to omchat.app", "Complete the move.
  Make the old site 301 to the new.")
- **Amends:** ADR-0353 and ADR-0355 where they name `om.lonunjie.org` as the web app's address

## Decision

1. OM's official web app, its Android host and its public links use `https://omchat.app`.
2. `https://om.lonunjie.org` answers 301 to the same path on `https://omchat.app`, after the new address is verified.
3. The relay release is read from the app's own origin.
4. OM's Cloudflare sign-in uses a new public client whose client URL is `https://omchat.app`.

## What this costs

The operator is OM's only user (2026-12-28: "Nobody uses OM except me. So move fast and no backwards compatibility."), so
there is no transition: `omchat.app` starts empty, the old address is not an official origin any more, and nothing is kept
working for builds made for it. What was saved under the old address stays in that browser, unreached.

## Design reading (one-time exception)

The operator accepted that this commit, an address change, lists each area by its summary instead of reading the `full`
areas in full ("no need to read the full design. I'm OK with that. It's just an address change."). The summaries and the
constitution digest were read. [`tools/design_gate.py`](../tools/design_gate.py) allows it for the commit that adds this record and no other.

## Where did authority go?

Nowhere new. The domain is the operator's own, at the same hosting provider, and the address remains a replaceable
distribution (ADR-0130).
