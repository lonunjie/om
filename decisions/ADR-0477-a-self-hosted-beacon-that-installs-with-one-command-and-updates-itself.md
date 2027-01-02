# ADR-0477 — A self-hosted Beacon that installs with one command and updates itself from signed releases

- **Status:** Accepted by operator request (Majal, 2027-01-02: "make it as easy as possible for users. with auto upgrades and auto maintenance, including dependencies upgrade (if any) built in. or we can make our server self-contained so it is lean and mean. include security and all."). Rule 4 departs from ADR-0129 rule 12 and **waits for the operator to confirm it in those words**. Nothing here is signed, released or published.
- **Date:** 2027-01-02
- **Scope:** `provider_reference` (ADR-0171); the SQLite Beacon of ADR-0211
- **Design sources read:** constitution digest; the metadata privacy documents and ADRs in full; SOFTWARE_SUPPLY_CHAIN_AND_UPDATES, PROVIDER_CONFORMANCE_SUITE, PROVISIONING_AND_BOOTSTRAP, CLIENTHOST_UPDATE_LIFECYCLE (section 4), HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY (sections 3 to 6), ADR-0036, 0046, 0077, 0129, 0130, 0211, 0358. **Summaries only:** discovery, relay reachability, the rest of provider deployment. **Not read:** CLOUDFLARE_REFERENCE_DEPLOYMENT, IMPLEMENTATION_INTERFACES, HOME_WAKE_CHANNEL, VULNERABILITY_RESPONSE beyond section 6.

## Decision

1. **One self-contained archive per processor** (x86-64, ARM64): the pinned Node.js runtime and the bundled Beacon. The machine needs no Node.js, no container and no package manager for the Beacon. SQLite is the one inside Node. A dependency upgrade is therefore an ordinary Beacon release: `release/pin-node.mjs` pins the newest Node.js 24 with its published checksum.
2. **Releases use OM's existing release chain**: pinned offline root, root-signed delegation, Ed25519 manifest signature, ML-DSA-65 co-signature on the delegation (ADR-0148, ADR-0182). Format `om.beacon-release/1`; the manifest names each archive's SHA-256 and size and the publication time. No new cryptography. The updater refuses anything unsigned, altered, older than what runs, or signed by a delegation older than one it has seen.
3. **One command installs** on Debian and Ubuntu: Caddy for automatic HTTPS (the person brings a domain name), the Beacon under a throwaway unprivileged account that may talk only to this machine, daily backups (three kept), daily update check, and the distribution's unattended security upgrades with an automatic restart at 04:00 when one needs it. The web server's access log stays off.
4. **Updates install by themselves seven days after publication** (ADR-0358 amendment 2's waiting time), after the new version has started once on a scratch directory, with a backup before the switch and a return to the previous version if it does not answer. `om-beacon auto off` makes every update the owner's command; `om-beacon update` installs at once.
5. **Backups are short-lived on purpose.** A copy holds encrypted envelopes that may since have been acknowledged or expired. Three daily copies bound that to about three days, root-only, on the same machine.

## Departure (rule 4)

ADR-0129 rule 12 and CLIENTHOST_UPDATE_LIFECYCLE section 4 allow automatic deployment only of a release seen by two independent transparency monitors, and ADR-0358 keeps every Cloudflare Beacon update the owner's tap because no monitor exists. This Beacon installs automatically with no monitor: a signature by OM's release key (online key under the 2-of-3 root) is the whole check, so a stolen release key could reach self-hosted Beacons after seven days. The waiting time and the switch-off reduce this; they do not replace monitors. A Beacon holds no message keys, so the exposure is what a Beacon can see and do (metadata, dropping messages) and, because the updater runs as root, the machine itself. To restore the rule instead: make automatic updates off by default, a one-line change in `readState`.

## Where did authority go?

To OM's release signers, over the owner's machine, for as long as automatic updates are on. Before, nobody could change a self-hosted Beacon but its owner. The owner takes it back with `om-beacon auto off`. The update host (a GitHub release) and the network gain nothing: they can withhold an update, not forge one. The installer script itself is trusted as fetched over HTTPS.

## Consequences

- Nothing installs until a signed Beacon release is published; publishing is the operator's step.
- A release is also how Node.js security fixes arrive, so a Node.js security release asks for a Beacon release.
- Not built: monitors, the signed SecurityAdvisory shortening of the wait, the ≥30-day eviction and sponsorship cases (PC-B03/B04, PC-D, PC-E).
