# ADR-0358 — A Beacon is updated from the person's OM app with the setup sign-in: no Worker Loader, no stored Cloudflare credential, no paid plan

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: "study the possibility and build the thin shell/loader for Beacons without using Worker Loader. We want normal users to stay on free Cloudflare accounts as far as possible", and to build and push it when the path is sound). It amends no audited text: it is the approval-required mode that [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../docs/architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md) section 4 rule 4 already allows, applied to the Beacon. Nothing here is released. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-22 (amended the same day: "Repair your Beacon", see the end)
- **Decided by:** agent under operator delegation
- **Builds on:** ADR-0349 and ADR-0353 (the short-lived Cloudflare sign-in and its pass-through), ADR-0354 (Beacons, guests), ADR-0178 (no running live-served code), ADR-0129 rule 12 and ADR-0133 section 2 (who decides an update; what must be said while no monitor exists), ADR-0186 and ADR-0304 (a Beacon stays free by default), ADR-UIUX-0019 (settings).
- **Replaces:** the plan in [`2026-12-21-beacon-updates-plan.md`](../docs/reports/completed/2026-12-21-beacon-updates-plan.md).
- **Design sources read in full:** ADR-0129, 0133, 0178, 0186, 0304, 0354, 0356 (0349 from its decision on, 0353 nearly all); [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../docs/architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md), [`PROVISIONING_AND_BOOTSTRAP.md`](../docs/architecture/providers/PROVISIONING_AND_BOOTSTRAP.md), [`SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md`](../docs/architecture/providers/SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md), [`VULNERABILITY_RESPONSE_AND_SECURITY_ADVISORIES.md`](../docs/architecture/providers/VULNERABILITY_RESPONSE_AND_SECURITY_ADVISORIES.md), [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../docs/architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md), [`UI_CORE_PLATFORM_CONTRACT.md`](../docs/architecture/ux/UI_CORE_PLATFORM_CONTRACT.md), [`AGENT_ARCHITECTURE_RULES.md`](../docs/process/AGENT_ARCHITECTURE_RULES.md), [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md), the settings brief of 2026-12-21; [`home-api.md`](../spec/protocol/home-api.md) sections 3 to 5. **Not read in full:** the other documents and ADRs that `tools/design_gate.py needs` lists for these paths (discovery, delivery, metadata, most UX and client documents, HOME_ONBOARDING_TIERS), and most of [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md) was read but not all.

## Context

The sign-in setup deploys one signed release into the person's own Cloudflare account and stops. Nothing updates it afterwards. The obvious shape, a thin Worker that loads OM's newest signed release, needs a way to run code that was not deployed with it.

What Cloudflare documents (read 2026-12-22):

- **Worker Loader is paid-only.** Dynamic Workers are "currently only available on the Workers Paid plan" ([pricing](https://developers.cloudflare.com/dynamic-workers/pricing/)).
- **Nothing else runs loaded code.** `eval()`, `new Function` and compiling WebAssembly from bytes are not available in a Worker ([web standards](https://developers.cloudflare.com/workers/runtime-apis/web-standards/)). So on the free plan **a loader is not possible**; new code reaches a Beacon only as a new deployment, and the question becomes who deploys it, with which permission.
- **Free limits:** 10 ms of CPU for an HTTP request or a scheduled run, and five scheduled triggers per account ([limits](https://developers.cloudflare.com/workers/platform/limits/)).
- **Tokens for one Worker exist since 2026-09-15** ([authorization](https://developers.cloudflare.com/workers/authorization/workers/)): an "Editor" token can deploy one named Worker and touch nothing else. It can be made only after that Worker exists, by hand in the dashboard or by a credential that may itself create tokens.
- **Uploading over a Worker** can keep its secrets without reading them (`keep_bindings`), and takes the pending Durable Object migrations in the same step ([upload metadata](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/)). A rollback across a Durable Object class change is refused ([rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)).

## The ways, compared

| Way | Free plan | Signature check | Credential at rest | What the person does | Verdict |
|---|---|---|---|---|---|
| Worker Loader shell | no | in the shell | none | nothing | out: paid |
| Shell that interprets signed code (a JavaScript engine in WebAssembly) | in name only: 10 ms of CPU | in the shell | none | nothing | out: too slow, and a second sandbox to audit |
| Beacon redeploys itself with a stored one-Worker token | yes | in the Beacon | yes, in the Worker strangers can reach | makes a token by hand, or grants OM the right to create tokens | not now: needs the operator, see below |
| App holds a stored one-Worker token | yes | in the app | yes, on the device | the same as above, then one tap | out: the same minting problem, and a lasting secret on a phone |
| **App signs in again for each update** | yes | in the app, against pinned roots | **none** | one tap and the sign-in they know | **chosen** |
| Deploy button or Workers Builds | yes | none by OM | a Git connection | keeps a GitHub account and copy | stays under "Other ways" |

## Decision

1. **The person's OM app is the update controller.** Settings > Your Beacon shows a card, "A new version is ready", with one button, **Update your Beacon**. It runs the same Cloudflare sign-in as setup, verifies the signed release against the roots built into the app, replaces the Beacon's code, hands the permission back, and is done only when the Beacon itself says it runs the new release. No bar, badge or background check: the question is asked when that page opens.
2. **Always the owner's choice, and honest about it.** Automatic deployment needs two independent transparency monitors and a delay (ADR-0129 rule 12, ADR-0133), and no monitor exists yet. So every update is approved by the owner, and the information text says that nobody independent has checked the version yet.
3. **The Beacon says what it runs, to its owner only.** New optional read `GET /v1/relay/release`, feature `om.relay.release.v1` ([`home-api.md`](../spec/protocol/home-api.md) section 3.6). The public capabilities document does not carry the version, so strangers cannot search for Beacons that are behind. A Beacon that cannot answer counts as 0.4.0, the last release without this read.
4. **What is replaced, and what is not.** The account is found by its own workers.dev name, which must match the Beacon's address, and the Worker's name must be one that setup gives out. The Beacon must accept this device's setup secret. A sign-in to another account changes nothing. The setup value and anything the owner set (call settings and their tokens) stay in place and are never read or resent.
5. **Refusals, all before anything is changed:** a release that does not verify; one that is not newer than what the Beacon reports (asked again right before the upload); a Beacon whose last Durable Object migration this release does not know; and any pending migration step that does more than add a SQLite class. Deleting, renaming or moving a class could lose stored messages and will need its own decision.
6. **No automatic rollback.** The upload is taken whole or not at all, so a failed one leaves the old release running. If the answer to the upload is lost, the Beacon is asked. OM does not put an older release back by itself: a brief slow start would look like a fault, Cloudflare refuses it across a Durable Object change, and it needs calls the pass-through does not allow. A faulty release is answered with a newer signed one; the owner can also use Cloudflare's own version list where no class changed.
7. **Nothing new in the path.** The update uses only the calls ADR-0353 already lets through. Relay releases are versioned from 0.5.0 on for the new read.

## The self-updating Beacon: possible, not chosen

A stored one-Worker token is now a small power: it can change that Beacon and nothing else. It is still not built, for these reasons:

- **Getting the token.** A person must create it by hand, or OM's sign-in must ask for the right to create tokens, a larger power than today's, passing through OM's site. Whether Cloudflare offers that right to OAuth clients was not verified.
- **Keeping it.** The Beacon answers strangers. A fault in it would let an attacker replace the Beacon for good instead of for one request. R-262 ([`PROVISIONING_AND_BOOTSTRAP.md`](../docs/architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) section 4) keeps provisioning credentials out of a Home. A second, private Worker would hold it more safely, but then nothing updates that one.
- **It would not save the tap yet.** Without two monitors the owner must still approve every update.

Revisit when transparency monitors exist. It then needs the operator's decision, because it departs from R-262.

## Where did authority go?

Nowhere new. The app already had this account-wide permission for the minute of a setup; it now asks for it again for the minute of an update and gives it back. OM's website, which serves the app and relays these calls, can see and could misuse that permission during that minute, as with setup (ADR-0353). The release signers decide what counts as a release; the owner decides whether it is installed. The Beacon gains no power over itself.

## Consequences

- A normal person stays on Cloudflare's free plan and needs no token, GitHub account or command line.
- Beacons that nobody updates stay old. An owner who never opens Settings > Your Beacon is not told. A notice elsewhere was left out, because it would be new product behaviour.
- The card appears only once a signed relay release of 0.5.0 or later is published. This change signs and releases nothing.
- No card for a Beacon on a custom domain or another host, for a guest, on a device without the setup secret, or while the Beacon cannot be reached (then the repair card of the amendment below).
- A Beacon made with the deploy button is updated too when its name matches. Its GitHub copy stays old, and a later push there would put the old code back.
- A new release can add plain settings and storage classes, but a plain setting a later release drops stays on the Worker, unused.
- **Not tried on a real Cloudflare account.** The tests use a stand-in for Cloudflare's API and the real Worker bundle in Miniflare. `migration_tag` in the script list, and `keep_bindings` together with migrations, are taken from Cloudflare's documentation and wrangler's source. The first real update should be made on a test Beacon.

Tests: `apps/web/src/core/beaconUpdate.test.ts` (through the real pass-through function), `apps/web/src/core/homeSettings.test.ts`, `packages/om-ui/src/home/BeaconUpdate.test.tsx`, `packages/om-provider-http/src/release.test.ts`, `packages/om-home-wire/src/release.test.ts`, `infra/cloudflare-home/test/release.test.ts` (old release to new over the same storage).

## Amendment 2026-12-22: "Repair your Beacon"

Operator's yes, 2026-12-22 ("yes, write the amendment and build Repair your Beacon"). Decision 4's "The Beacon must accept this device's setup secret" and decision 5's comparison with what the Beacon reports cannot hold for a Beacon that gives no answer, which is exactly when a fixed release is needed most. For that case only:

1. **When it is offered.** The Beacon gives no answer (or only a gateway's error page) twice, a few seconds apart, and OM's own site can be read at that moment, so the device is online. A Beacon that answers, even to refuse this device, is never repaired this way. The card in Settings > Your Beacon says "Your Beacon isn't answering", with one button, **Repair your Beacon**. The alerts area (ADR-0359) shows the same after two missed checks at least two minutes apart; "Not now" puts it away for a day.
2. **What proves it is the owner's.** Two things, both needed: this device holds the setup secret bound to exactly that address, which it stored only after the Beacon accepted it; and the Cloudflare sign-in is for the account whose workers.dev name is in the address, holding a Worker of that name. Whoever controls that account can replace the Worker anyway, so this gives nobody a new power.
3. **What prevents an older release.** The app keeps the newest release it has seen the Beacon run (address and version, on the device only) and refuses anything older. The same release again is allowed. The migration rules of decision 5 stand, so a release that does not know the Beacon's stored data is refused. **Remaining gap:** if another device updated the Beacon and this one never saw it, and OM's site then offered an older signed release with the same storage classes, the older one would be accepted. That needs OM's site to go backwards; the signature still holds.
4. **Consent is separate.** A sign-in started by "Update" never repairs. If the Beacon answers again by the time the person returns, nothing is replaced, unless it then reports an older release, which is an ordinary update.
5. **Done only when it answers.** The Beacon must report the release, as before. Otherwise the card says it still isn't answering and offers Check again.
6. **What it cannot tell or fix.** From a web page, a broken Beacon, a used-up free day (Cloudflare's [error 1027](https://developers.cloudflare.com/workers/platform/limits/)) and an outage at Cloudflare look the same. The card says so and gives the time the free use starts again. A repair does not restore a deleted Beacon, a removed setup value, or a workers.dev address that was switched off, and it cannot help when the newest release is itself the faulty one, until a newer one is signed.

No new call passes through OM's site, nothing is stored at Cloudflare, and no new permission is asked. Design sources: those above, plus ADR-0359. Tests: `beaconUpdate.test.ts` ("repairing a Beacon that does not answer"), `SystemAlerts.test.tsx`, `release.test.ts` of `om-provider-http`. Not tried on a real Cloudflare account.

### Updates without the tap: what the two monitors are

Recorded because the operator asked. A monitor does not judge whether a release is good. It watches a public, append-only log of releases and signs a statement that it saw this release there, the same one everybody else sees. That stops a stolen release key from being used quietly against a few people. OM has no monitor yet. Its releases are on a public log since 2026-12-22 ([release log](../deploy/release-log/README.md)), though nothing in the app asks for that yet. The two must be run by different, independent parties (ADR-0133), so two monitors run by SeedLife would not count. An unattended update would also need the stored one-Worker token above and the operator's yes to depart from R-262. Under ADR-0347 outside parties belong to the stability phase.

## Amendment 2, 2026-12-22: a used-up free day, the waiting time, and the stored key

Operator's yes, 2026-12-22 ("yes, build the alert fix. apply the other improvements").

1. **A used-up free day is not a broken Beacon.** The app keeps today's last free-use reading on the device. If the Beacon then goes silent and that reading was 80% or more, the alerts area says the free use has probably run out, and when it starts again, in place of "isn't answering" and Repair. It is a likely cause, not a proof; the Repair card stays in Settings. A Beacon that is silent for someone whose last reading was low still offers Repair. A custom server keeps the existing "Messages are waiting to send" bar (ADR-0359 decision 4).
2. **Waiting time for a Beacon that would update itself (not built).** Seven days for an ordinary release; 24 hours for one a signed SecurityAdvisory covers (never below 1 hour, as ADR-0129 rule 12 has it). ADR-0129's 24-hour default for ClientHost deployment is unchanged.
3. **The stored key, if that is ever built.** A token limited to the one Worker, sealed on the person's device (DeviceVault), listed under Connected services with one-tap revoke. Never in the Beacon, and never the account-wide sign-in permission. Whether OM's Cloudflare sign-in can create such a token is **not verified**; until it is, updates stay one tap. R-262 as written allows a retained refresh token, not this; building it needs its own decision.
4. **Monitors.** [`deploy/monitor/`](../deploy/monitor/README.md) now holds what an outside party runs. None is listed yet.

Design sources read for amendment 2: SOFTWARE_SUPPLY_CHAIN_AND_UPDATES, CLIENTHOST_UPDATE_LIFECYCLE (in part), PROVISIONING_AND_BOOTSTRAP (section 4), ADR-0129, ADR-0133, ADR-0359. **Not re-read:** the other documents `tools/design_gate.py needs` lists for the touched paths.
