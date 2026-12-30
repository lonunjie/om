# OM reference Home on Cloudflare

The first `provider_reference` implementation (ADR-0171): a Worker plus SQLite Durable Objects that implements the
[OM Home API v1](../../spec/protocol/home-api.md) reference HTTP binding as an **untrusted, operatorless-by-design**
store-and-forward Home. It is replaceable and never a protocol dependency (absolute rule 18).

| Role | Durable Object | Endpoints |
|---|---|---|
| Relay (mailbox) | `MailboxQueue`, one per queue | `POST /v1/relay/{queues,deposit,deposit-quiet,drain,ack,rotate}`, `POST` / `DELETE /v1/relay/deposit-capabilities`, optional `GET /v1/relay/wake` (WebSocket, `om.relay.wake.v1`) |
| Key material | `KeyPool`, one per DeviceID | `PUT /v1/keys/bundles/{device}`, `POST /v1/keys/fetch`, `DELETE /v1/keys/bundles/{device}/generations/{n}` |
| Descriptor store | `DescriptorStore`, one per id | `PUT` / `GET` / `DELETE /v1/discovery/descriptors/{id}` |
| IntroGate | `IntroGate`, one per recipient service | `POST /v1/intro/{tickets,requests,drain}` |
| Blob spool (optional, `om.blob.spool.v1`) | `BlobSpool`, one per Home | `POST /v1/blobs`, `GET` / `DELETE /v1/blobs/{locator}` (owner admission to create; bounded to 32 MiB, 4 MiB each, 64 objects, 7 days; `OM_BLOB_SPOOL=0` turns it off) |
| RecoveryStore (optional, `om.recovery.store.v1`) | `RecoveryStore`, one per Home | `PUT` / `GET` / `DELETE /v1/recovery/records/{locator}`, `POST /v1/recovery/{requests,vetoes}`, `GET /v1/recovery/requests/{digest}/vetoes`, `PUT /v1/recovery/inbox/{id}`, `POST /v1/recovery/inbox/{id}/{drain,ack}` ([`home-api.md`](../../spec/protocol/home-api.md) section 8; owner admission to create; shape checks only, no signature is verified, no time is returned; `OM_RECOVERY_STORE=0` turns it off) |
| Publication mirror (optional, `om.publication.mirror.v1`) | `PublicationMirror`, one per Home | `PUT` / `GET /v1/publications/{id}/{log}/{page}`, `DELETE /v1/publications/{id}` and `.../{id}/{log}` ([`home-api.md`](../../spec/protocol/home-api.md) section 9, [ADR-0365](../../decisions/ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md); owner admission to write and delete, public read; 10 channels of 64 MiB; `OM_PUBLICATIONS=0` turns it off; migration `v8`) |
| Media leases (optional, `om.media.turn.v1`) | none (the usage meter keeps reservations) | `POST /v1/media/turn` (owner admission; ADR-0221). The owner's own issuer through the `MEDIA_TURN` binding, or Cloudflare TURN (below) |
| Call forwarding (optional, `om.media.sfu.v1`) | `SfuRoom`, one per forwarding room | `/v1/media/sfu/...` ([ADR-0305](../../decisions/ADR-0305-group-call-forwarding-message-shapes.md); owner admission to create rooms, a seat capability for each participant) |
| Capabilities | none | `GET /.well-known/om-provider-capabilities` |

The wake channel ([`HOME_WAKE_CHANNEL.md`](../../docs/architecture/providers/HOME_WAKE_CHANNEL.md), ADR-0185) lets a connected client be told that a newer item exists instead of polling on a timer. It is optional and advertised; `OM_WAKE=0` in `wrangler.jsonc` `vars` turns it off. Sockets hibernate, so an idle queue costs only keepalive pings.

Not implemented and not advertised: sponsorship, long-term blob storage (so no R2, KV or Queues binding is needed). The RecoveryStore needs the Durable Object migration `v4` and the blob spool `v2` (`wrangler.jsonc`, and the template's [`wrangler.json`](release/template/wrangler.json), which a test keeps identical); migrations are append-only, so a relay deployed from release 0.1.x upgrades in place (`test/upgrade.test.ts`).

## Group calls through Cloudflare Realtime (optional)

ADR-0304 lets a Home forward large group calls, and hand out TURN leases for direct calls on hard networks, through Cloudflare Realtime in the owner's own Cloudflare account. Both stay off until they are set up, and both need owner admission (`OM_ADMISSION`), the usage meter and migration `v6`.

The app's sign-in setup, "Update your Beacon" and "Help for calls" in Settings can make both and set all of these values as secrets ([ADR-0381](../../decisions/ADR-0381-setup-turns-on-help-for-calls.md)). That is off until OM's OAuth client lists the Realtime scope. They never replace values that are set already. By hand, in the Cloudflare dashboard under Realtime:

1. **Forwarding:** create a Realtime SFU app. Set the Worker variables `OM_REALTIME_API_BASE` to `https://rtc.live.cloudflare.com/v1` and `OM_REALTIME_APP_ID` to the app's ID, and the app's token as the secret `OM_REALTIME_APP_TOKEN` (`wrangler secret put OM_REALTIME_APP_TOKEN`).
2. **TURN:** create a TURN key. Set `OM_REALTIME_TURN_KEY_ID` to its ID and its API token as the secret `OM_REALTIME_TURN_KEY_TOKEN`, with the same `OM_REALTIME_API_BASE`. Set `OM_MEDIA_STUN` as well (Cloudflare's is `stun:stun.cloudflare.com:3478`), so that direct calls can find a way between two networks without the relay.
3. **Budget (optional):** `OM_MEDIA_BUDGET_GB` sets the month's media budget, shared by forwarding and TURN (default 900, below Cloudflare's free 1,000 GB). Forwarded tracks are charged at their layer's ceiling for each started minute; each TURN lease reserves 414 MB, its most for 10 minutes. When the budget is spent the Home refuses new pulls and leases until the next UTC month. Only the holder of one admission secret may change the choice to pay past the budget: with a single `OM_ADMISSION` hash that is its holder; with several, set `OM_MEDIA_OWNER` to the owner's admission hash, or nobody may (call review C-3).
4. **Past the budget:** large calls end by default. The owner can choose instead, in OM's settings (`PUT /v1/media/settings`), to keep going billed up to a monthly limit in whole US dollars; each dollar adds 20 GB at Cloudflare's listed $0.05 per GB, and the bill goes to the owner's own Cloudflare account.

Secrets never go in `wrangler.jsonc`, the repository or a release. Cloudflare's pages do not say whether an account needs a payment method before Realtime works (read again 2026-12-25); the owner learns that when setting it up.

## Your own R2 storage for large files (optional)

Without it the spool takes 4 MiB a file and 32 MiB in all. The owner may add their own R2 bucket, so that a large video can
be sent in pieces (ADR-0422):

1. In the Cloudflare dashboard, turn on R2 (Cloudflare may ask for a payment card) and create a bucket.
2. In the Worker's settings, add an R2 bucket binding named `OM_STORE` for that bucket.

The Beacon then takes 16 MiB objects, up to 2 GiB in all, and keeps them no longer than any spooled object. It also keeps
up to 7 GiB of the owner's storage pool there, with no expiry (ADR-0425; together below R2's free 10 GB, which every bucket
in the account shares). It holds only sealed bytes. Removing the binding returns it to the small spool and no pool; what is
in the bucket stays there and can be deleted by hand. An update from the app keeps the binding. The app has no button for
this yet, and the template deploy does not accept the binding.

## Properties that matter

- **Sees only sealed objects.** A deposit must be a profile-1 `SealedDeliveryEnvelope` or a `MessageRequest`; anything else is
  `invalid_request`. The Home cannot open either.
- **Capabilities are held as hashes.** Deposit, receive and admin capabilities are separate; none appears in a URL, cookie or log.
- **No logs, no addresses.** `observability` is off in `wrangler.jsonc`, no code reads a network-address header (a test enforces it).
- **Typed errors only**, from the registered HomeError set; a forged capability and a full queue answer identically.
- **Limits are typed**: size, per-capability rate, queue items and bytes, retention, replay set, ticket uses.

## Develop and test (no Cloudflare account, no network)

```sh
cd /path/to/om
pnpm install --frozen-lockfile
pnpm exec vitest run infra/cloudflare-home        # conformance cases against the real Worker bundle in workerd
node infra/cloudflare-home/test/serve.ts 8788     # the Home on http://127.0.0.1:8788 for local manual runs
```

`wrangler` 4.100.0 and `miniflare` 4.20260611.0 are pinned devDependencies (the 4.100 line is the last that uses a stable
miniflare). `pnpm approve-builds` is set to deny the esbuild, sharp and workerd install scripts; nothing needs them.

## Per-user deploy template (signed relay release)

Every person deploys their own copy (ADR-0186). The template repository content is built, not hand-edited: `release/` holds the template skeleton
(`release/template/`), the verifier (`release/verify-relay.mjs`, shipped as `verify.mjs`, which uses `release/verify-chain.mjs`, a link to the web release verifier) and the builder.

```sh
cd /path/to/om
node infra/cloudflare-home/release/build.mjs --sign-from-vault        # needs a clean tree; writes dist/relay-template/om-relay-<version>/
# add --append-digest-log to also append the release to deploy/release-log/relay-digests.jsonl (commit that line)
node infra/cloudflare-home/release/verify-relay.mjs dist/relay-template/om-relay-<version>
node infra/cloudflare-home/release/build.mjs --compare dist/relay-template/om-relay-<version>    # rebuild from this checkout, compare bytes
OM_HOME_BUNDLE=$PWD/dist/relay-template/om-relay-<version>/relay/worker.js pnpm exec vitest run infra/cloudflare-home   # the whole suite on the released bytes
```

Design and gaps: [`2026-11-03-relay-deploy-template.md`](../../docs/reports/2026-11-03-relay-deploy-template.md); deviations D14 to D18 in the status report below.

Deviations from the spec and the deploy plan: [`2026-10-28-relay-status.md`](../../docs/reports/2026-10-28-relay-status.md).
Threat model: [`2026-10-28-relay-threat-model.md`](../../docs/reports/2026-10-28-relay-threat-model.md).
