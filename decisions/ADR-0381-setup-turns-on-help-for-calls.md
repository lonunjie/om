# ADR-0381 — Setup turns on help for calls in the person's own account

- **Status:** Accepted for engineering, by ADR-0379 (P-09: a choice that follows from it is made, not asked). On in the web build since 2026-12-28 (scope `realtime.write`, see "Turning it on"); not released yet. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Amends:** ADR-0304 rule 6 (the setup is no longer only manual), ADR-0353 (four more kinds of call pass through), ADR-0358 (an update may add settings the Beacon lacks, and its last sentence of decision 7).
- **Builds on:** ADR-0130 rule 2, ADR-0221, ADR-0304, ADR-0305, ADR-0349, ADR-0353, ADR-0358, ADR-0377, ADR-0379.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`, `metadata_privacy`, `ux_accessibility_personalization` and `provider_deployment_supply_chain`; the constitution digest; [`CALLS_AND_REALTIME_MEDIA.md`](../docs/architecture/calls/CALLS_AND_REALTIME_MEDIA.md); ADR-0304, 0305, 0326, 0349, 0353, 0358, 0377 and 0379. ADR-0221 up to its endpoint rules. Summaries of `discovery_first_contact` and `relay_reachability`. **Not read:** the other call ADRs (0217 to 0220, 0293, 0300) in full.

## Context

A group call with more than 4 devices needs a forwarder, and two people on networks that block direct calls need TURN. Both run in the person's own Cloudflare account (ADR-0304). The Beacon has supported both since ADR-0305, but its owner had to make a Realtime app and a TURN key in Cloudflare's dashboard and put five values on the Worker by hand. The one-button setup did none of it, so almost nobody has them.

What Cloudflare documents (read 2026-12-25):

- An app and a TURN key can be made by API: [`POST /accounts/{id}/realtime/sfu_apps`](https://developers.cloudflare.com/api/realtime/sfu/apps/methods/create/) and [`POST /accounts/{id}/realtime/turn_keys`](https://developers.cloudflare.com/api/realtime/turn/keys/methods/create/). Each answers once with an id and a secret. The permission is Realtime ([get started](https://developers.cloudflare.com/realtime/sfu/get-started/)).
- OAuth scopes match API token permissions, and their exact ids come from `GET /oauth/scopes`; a client can mark a scope optional, and the person may then decline it ([create an OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/), [consent](https://blog.cloudflare.com/task-based-oauth-consent/)). **No page read names the Realtime scope's id.**
- The first 1,000 GB a month are free for forwarding and TURN together, then $0.05 per GB ([pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/), [TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/)).
- **No page read says whether a free account without a payment method gets either.** One developer's public report says a new account was first asked to subscribe with a payment method on file, at $0. So a free account may well be refused, and the design must be good in that case.

## Decision

1. **The same sign-in does it.** Setup, "Update your Beacon" and starting over also make one app and one TURN key, named "OM calls (om-relay)" after the Beacon. "Repair your Beacon" does not ask for it.
2. **The secrets go to the Beacon and nowhere else.** They come back in the answer to "create", are held in memory for the seconds until the Worker is uploaded, and go in that same upload as secret bindings. They are never stored on the device, logged, shown or put in an address.
3. **A refusal never stops the Beacon.** Whatever the account answers, the Beacon is made or updated. It is both or neither: what was half made is deleted again. The person then reads that help for calls is off, which calls may fail, and where to try again. OM does not subscribe to anything, does not add a way to pay and does not send the person to a payment page.
4. **An owner's own values are never replaced.** On a Beacon that exists, OM first reads the names of everything set on it, secret or not, and makes only a kind that is missing. A setting that is there stays as it is: another STUN server, another address, an app or key that is only half set. With the owner's own issuer of TURN permits (`MEDIA_TURN`, ADR-0221) OM makes no TURN key, and the update keeps that issuer. If the names cannot be read, nothing is made.
5. **Existing Beacons.** Settings, Your Beacon, More shows "Help for calls" only when the Beacon runs the newest release, accepts this device, and says it does not offer both features. An older Beacon gets it with its ordinary update. The card uploads the same signed release with the new values. It is done when the Beacon itself says it offers both; if the account refuses, nothing is changed.
6. **STUN comes with it.** Direct calls between two homes usually need to learn their own public address, so `OM_MEDIA_STUN` is set to Cloudflare's STUN server together with the TURN key, unless the owner set one. Cloudflare then sees the caller's address and the time, which it already sees as the host of the Beacon and of TURN. Stricter privacy levels stay relay-only (ADR-0221).
7. **The money rules do not move.** The Beacon still stops at 900 GB a month by default, and only its owner can choose to pay past that (ADR-0304 rules 3 and 4). It counts only its own use: somebody who uses Realtime for something else in the same account shares the 1,000 GB with it.
8. **Nothing is left behind.** "Remove my Beacon too" deletes the app and key of that name as well (ADR-0377). A new setup under the same name first deletes a leftover of that name. Nothing with another name is touched.
9. **Off until the scope is registered.** Cloudflare refuses a whole sign-in that asks for a scope the client does not list. The build asks for it only when `VITE_OM_CF_OAUTH_CALLS_SCOPES` is set. Unset, the sign-in, its words and what it makes are exactly as before.

## Alternatives

| Way | Why not |
|---|---|
| A separate sign-in for calls during setup | Two consent pages for one thing |
| Write the secrets with separate API calls after the upload | More calls through the site, and a Beacon that is half configured in between |
| Ask for the scope now, with a guessed id | One wrong letter stops every new setup |
| One OM-run app and key for everybody | OM would carry other people's calls and pay for them (ADR-0304 rule 1) |

## Where did authority go?

For the minutes of the sign-in, the permission also covers Realtime in the whole account, and the page says so (ADR-0130 rule 2). OM's website, which relays these calls, could see the two new secrets as they pass, as it can already see the Worker upload (ADR-0353). Whoever has them can use the person's Realtime allowance outside the Beacon's own stop. They cannot open a call: media stays end-to-end encrypted. The owner can delete the app or key in Cloudflare at any time.

## Turning it on

1. Done (2026-12-28 PHT): the scope that may write is `realtime.write`, and OM's client lists it as an **optional** scope, so a person who declines it still gets a Beacon. The operator's agent read this from the account that owns the client; the build environment could not check it (its network does not reach Cloudflare).
2. Done: `VITE_OM_CF_OAUTH_CALLS_SCOPES=realtime.write` in `apps/web/.env.production`. It reaches people with the next web release.
3. **Open, the operator's:** try it once on a real free account without a payment method, and record here what Cloudflare answers. Check in the same try that the sign-in opens (a scope the client does not list refuses the whole sign-in) and that no secret's value is in the Worker settings answer.

"Remove my Beacon too" also says that its permission covers Realtime.

## Consequences

- If Cloudflare wants a payment method, most free accounts stay without this help. A group call then needs one participant whose Beacon has it.
- After a lost answer to an upload, an app and a key can stay in the account unused until the next setup or removal. They cost nothing.
- Reading what is set also brings the values of plain settings to the device, through OM's website (ADR-0353). The app looks at names only and keeps nothing. Cloudflare's page for that call does not say whether a secret's value could be in the answer ([settings](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/script_and_version_settings/methods/get/)); check it in the trial above.
- An ordinary update that does not ask for help for calls does not look for the owner's own issuer and may drop it (a service binding is not in the list of what an update keeps). That was so before and is not changed here.
- Not tried on a real Cloudflare account. Tests use a stand-in for the account behind the real pass-through (`apps/web/src/core/cloudflareCalls.test.ts`, `beaconUpdate.test.ts`, `cloudflareSetup.test.ts`, `cfSetupPassthrough.test.ts`), the browser specs' stand-in account (`apps/web/e2e/cloudflare-fixture.ts`) and the real Beacon program in Miniflare with the settings setup makes (`infra/cloudflare-home/test/calls-setup.test.ts`).

## What calls still cannot do

- **Without TURN and STUN on either side's Beacon, a one-to-one call connects only when the two devices can reach each other directly**, for example on the same network. The app has no built-in server for this (ADR-0221), and the one-button setup has not set one up so far.
- A group call that grew past 4 devices stays forwarded when it shrinks, and always shows the small video size (360p).
- Credentials already handed out when the monthly stop is reached work until they expire, at most 10 minutes.
- Cloudflare Realtime is the only forwarder built.
- **One-to-one calls** have an end-to-end test in real browsers with the real Core and a local Beacon (`apps/web/e2e/calls.spec.ts`; not run again for this change). A relayed call through a local TURN server is a separate run that is left out by default.
- **Forwarded group calls** have one with five real browser pages, the real Beacon program and a local forwarder, with the keys handed in by the test instead of Core (`apps/web/e2e/forward-call`). It failed on 2026-12-25 because the test handed out the devices' permits one after the other: the fifth got its own after the 20 seconds a device waits before it gives up. The test now hands them out together, as a call does, and passes in Chromium.
- Nothing has been tested through Cloudflare's own servers.
