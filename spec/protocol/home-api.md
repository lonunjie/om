# OM Home API v1

- **Status:** Normative W0 interface freeze (ADR-0133), amended by ADR-0138 and ADR-0140; additive RecoveryStore extension (section 8, ADR-0201)
- **API major:** 1
- **Encoding:** canonical deterministic CBOR for protocol bodies; opaque ciphertext remains bytes
- **Transport:** any authenticated byte transport satisfying `NetworkTransport`; HTTPS is the reference binding

## 1. Authority model

A Home is a replaceable bundle of provider capabilities, never account authority. Requests use the narrowest
operation-scoped capability available. AccountID is not a bearer credential. A provider may co-host roles, but each
role exposes only its declared namespace and metadata descriptor.

Every response carries `api_major=1`; additive behavior is advertised through `ProviderCapabilities.features`.
Unknown major versions fail with `unsupported_version`. Unknown optional feature ids are ignored; unknown required
feature ids fail closed.

## 2. Request authentication classes

| Class | Used for | Rule |
|---|---|---|
| `deposit_cap` | relay deposit | unguessable scoped capability; no account identity required |
| `receive_cap` | drain/ack/rotate | scoped receive capability bound to queue generation |
| `relationship_cap` | key bundle fetch / per-contact operations | minted to an accepted relationship, revocable independently |
| `relay_admin_cap` | mint/revoke deposit capabilities for one mailbox/queue family | provider-resource capability; not AccountID/DeviceCredential authority |
| `directory_publish_cap` | publish/replace one descriptor namespace entry | provider-resource capability; clients remain authoritative for descriptor/account validation |
| `key_publish_cap` | publish/rotate one device's provider-local key pool | provider-resource capability; does not authorize the device in AccountControlState |
| `recovery_record_read_cap` | fetch one encrypted RecoveryRecord | derived from RecoveryRoot for one RecoveryStore scope; ciphertext-read only |
| `recovery_record_write_cap` | put/replace one encrypted RecoveryRecord | separately derived from RecoveryRoot; ciphertext-write only |
| `recovery_auth` | recovery-request store/fan-out | valid signed RecoveryRequest/RecoveryPolicy proof; never provider discretion |
| `sponsor_cap` | sponsored mailbox redemption | single-use, no-chain sponsorship capability |
| `blob_cap` | encrypted blob put/get | object-scoped random capability; provider never receives blob key |
| `blob_repair_cap` | repair one explicitly scoped BlobLocationRecord set | provider-resource capability; not account/controller authority |
| `public_read` | explicitly public descriptor/capability docs | no secret auth; rate limits allowed |

## 3. Operations

Routine provider administration uses **resource-scoped opaque capabilities**, not AccountControlState or
DeviceCredential credentials (ADR-0138). The capability proves authority only over the provider resource named by its
class. Reusing a capability can let that provider correlate operations on the same resource; it never becomes a
global device/account identifier and never counts as protocol identity authority. Canonical signed objects are still
validated end-to-end by clients.

Reference HTTP paths are bindings, not semantic authority.

| Operation | Reference binding | Auth | Request/response body | Required failures |
|---|---|---|---|---|
| relay deposit | `POST /v1/relay/deposit` | `deposit_cap` | `RelayDepositRequest -> RelayDepositReceipt` | quota, expired, revoked, payload_too_large, retryable |
| quiet relay deposit | `POST /v1/relay/deposit-quiet` | `deposit_cap` | `RelayDepositRequest -> RelayDepositReceipt` | as relay deposit; optional feature `om.relay.quiet.v1`; stored and drained the same, but the Home never sends a push for it (ADR-0387); a Home without it answers `not_found` and stores nothing |
| presence | `POST /v1/relay/presence` | `deposit_cap` | `{0: 1, 1: cap} -> {0: 1, 1: 0 none, 1 online or 2 seen, ? 2: seen_at}` | optional feature `om.relay.presence.v1` (ADR-0403): answers only while the queue's owner shares, which its wake socket says with key 2 = 1 in the first frame; every other case, a bad capability included, answers `none`; held first as free use runs out |
| relay drain | `POST /v1/relay/drain` | `receive_cap` | `RelayDrainRequest -> RelayDrainResponse` | moved, revoked, retryable |
| relay ack | `POST /v1/relay/ack` | `receive_cap` | `RelayAckRequest -> Empty` | not_found, stale_generation |
| relay rotate | `POST /v1/relay/rotate` | `receive_cap` | `RelayRotateRequest -> RelayRotateResponse` | revoked, retryable |
| relay queue retire | `POST /v1/relay/queues/{queue}/retire` | admin cap | `QueueRetireRequest -> empty` | revoked, retryable; idempotent per request id; feature `om.relay.queue-retire.v1`; the address stays tombstoned until the later of the longest grant lifetime and the retry horizon, and an unused queue expires after 400 days (or the longest grant lifetime plus 14 days) |
| mint deposit capability | `POST /v1/relay/deposit-capabilities` | `relay_admin_cap` | `MintDepositCapabilityRequest -> DepositCapabilityRecord` | unauthorized, quota |
| revoke deposit capability | `DELETE /v1/relay/deposit-capabilities/{id}` | `relay_admin_cap` | idempotent | not_found is success-equivalent |
| publish descriptor | `PUT /v1/discovery/descriptors/{id}` | `directory_publish_cap` | signed ContactDescriptor | stale_generation, invalid_signature |
| fetch descriptor | `GET /v1/discovery/descriptors/{id}` | public/opaque locator policy | signed ContactDescriptor | not_found, moved |
| IntroGate ticket | `POST /v1/intro/tickets` | recipient-controlled capability | `IntroTicketRequest -> IntroductionTicket` | quota, policy_denied |
| submit MessageRequest | `POST /v1/intro/requests` | ticket/admission proof | `MessageRequest` | admission_denied, spent_token, payload_too_large, expired |
| drain MessageRequests | `POST /v1/intro/drain` | recipient capability | opaque accepted queue | retryable |
| key bundle publish | `PUT /v1/keys/bundles/{device}` | `key_publish_cap` | signed AsyncKeyBundle | stale_generation, invalid_signature |
| key bundle fetch | `POST /v1/keys/fetch` | `relationship_cap` | requested DeviceID set -> bundles | unauthorized, revoked, not_found |
| key generation revoke | `DELETE /v1/keys/bundles/{device}/generations/{generation}` | `key_publish_cap` | idempotent best-effort deletion | not_found is success-equivalent |
| sponsorship redeem | `POST /v1/sponsorship/redeem` | `sponsor_cap` | `SponsoredMailboxGrant` (the reference binding of section 3.4 answers the same facts as JSON) | spent_token, expired, quota |
| RecoveryRecord put | `PUT /v1/recovery/records/{opaque_locator}` | `recovery_record_write_cap` | `RecoveryRecordPutRequest -> Empty` | unauthorized, quota |
| RecoveryRecord get | `GET /v1/recovery/records/{opaque_locator}` | `recovery_record_read_cap` | `RecoveryRecordGetRequest -> RecoveryRecordGetResponse` | unauthorized, not_found, retryable |
| RecoveryRequest fan-out | `POST /v1/recovery/requests` | `recovery_auth` | signed RecoveryRequest | invalid_signature, stale_generation, rate_limited |
| blob put | `POST /v1/blobs` | `blob_cap` | encrypted bytes + policy -> locator | quota, payload_too_large |
| blob get | `GET /v1/blobs/{opaque}` | `blob_cap` | encrypted bytes | not_found, expired |
| blob location repair | `POST /v1/blobs/repair` | `blob_repair_cap`/relationship policy | signed BlobLocationRecord set | invalid_signature, stale_generation |
| moved/forwarding lookup | normal fetch response | as original op | typed `moved` error with signed successor locator/proof | moved |
| capabilities | `GET /.well-known/om-provider-capabilities` | public | ProviderCapabilities JSON/CBOR | retryable |

Providers may expose additional endpoints only as advertised optional capabilities. A core client never branches on a
vendor name.

### 3.1 Bearer-capability transport hygiene (ADR-0141)

Every `*_cap`/relationship/recovery provider capability in this API is a bearer secret. It is carried only through an
authenticated encrypted transport. For HTTP, a client uses the `Authorization` header or the operation's frozen
encrypted/authenticated CBOR authorization slot; bearer capability bytes MUST NOT appear in a URL path, query string,
fragment or cookie. A browser-facing implementation uses `Referrer-Policy: no-referrer`, does not forward credentials
through cross-origin redirects, and marks authenticated/private responses `Cache-Control: no-store`. Equivalent
non-HTTP transports MUST provide the same no-cache/no-forward semantics.

Providers, gateways and clients redact bearer capability bytes from ordinary access/application/proxy logs, analytics,
telemetry, crash reports and diagnostics. A debugging identifier, if needed, is a non-reversible deployment-local
fingerprint that is not accepted as authorization. Opaque locators such as a hash of a read capability are not bearer
credentials, though they remain privacy-sensitive metadata.

### 3.2 Provider-resource capability rules

Provider-resource capabilities are at least 256 bits of CSPRNG/approved-KDF output, scoped to one provider and one
resource/operation family, independently rotatable, and never reused across unrelated providers or roles. A provider
may bind them to its local resource record, but must not require AccountID or DeviceCredential merely to service that
resource.

A provider that stores a signed object is not the authority that makes the object valid. Clients reject stale,
revoked, misbound or invalidly signed descriptors/bundles even if a provider accepted the write.

For RecoveryRecord storage, `opaque_locator = DS-HASH(OM-RECOVERY-RECORD-LOCATOR-v1, recovery_record_read_cap)`.
The read and write capabilities are independently derived from RecoveryRoot and the provider's advertised
`recovery_scope_id` using the domain-separation labels in [`om-domain-separation.json`](../registries/om-domain-separation.json). Neither value contains or is
derived from AccountID.

The encrypted RecoveryRecord v1 carries authenticated `record_generation`, `recovery_epoch` and
`last_known_acs_head`. A provider may reject an obviously lower generation it has seen, but client-held monotonic
high-water state is the rollback boundary. The snapshot is advisory/potentially stale: after recovery, clients
revalidate provider routes/capabilities/descriptors and validate ACS state through the normal account-control chain.
The provider never upgrades a RecoveryRecord observation into account authority.

### 3.3 KeyMaterialProvider freshness and privacy (ADR-0140)

`AsyncKeyBundle` v1 carries no `acs_generation` or `acs_state_hash`; retired numeric keys 3 and 4 are rejected and never reused. The provider therefore cannot require those account-wide values to store or fetch a bundle. The fetcher authenticates the bundle's `DeviceCredential` against the **relationship-pinned trusted peer ACS**.

The signed-prekey `generation` is one monotonic namespace per `(DeviceID, CryptoProfile)` across **all** provider pools. A provider MAY reject a publish lower than the highest generation it has locally seen, but that check is only an availability/operational aid. The recipient's durable `(peer AccountID, peer DeviceID, CryptoProfile) -> (highest_generation, generation_core_hash)` state is the rollback boundary. Moving to another provider, changing `provider_pool_id`, or invoking the generation-delete operation MUST NOT reset or lower that floor.

The provider may hold different one-time-prekey inventories and expiry times for the same signed-prekey generation at different pools. One-time prekeys are device-signed over the ADR-0140 context including `provider_pool_id`; copying an item to another pool does not create a valid item there. The generation-delete operation is best-effort cleanup after rotation/compromise and is never evidence that an older generation is safe to accept.

### 3.4 Guest passes (ADR-0354)

A Home that offers sponsorship advertises the feature `om.sponsorship.v1` and its limits (`max_guests`, `max_passes_per_day`, the guest quotas). Everything below is owner-only except redeem. Owner calls carry the owner's admission secret (`om-admission`); no guest or pass can mint, list or remove.

| Operation | Binding | Body | Answer | Failures |
|---|---|---|---|---|
| mint pass | `POST /v1/sponsorship/passes` | `{ request_id, expires_at }` (at most the invite's expiry, at most 14 days ahead) | `{ pass }`: 24 random bytes, base64url, single use | `unauthorized`, `quota` (open passes, 32 at most) |
| redeem pass | `POST /v1/sponsorship/redeem` | `{ pass, admission_hash }`: `admission_hash` is `admissionHash` of a 32-byte secret the guest made on its own device | `{ guest_id, expires_at, limits }` | `spent_token`, `expired`, `quota` (10 guests live, or 5 redemptions in the UTC day: the caller then goes to normal setup) |
| list guests | `GET /v1/sponsorship/guests` | none | `[{ guest_id, redeemed_at, expires_at, state }]`: no names (the Home has none) | `unauthorized` |
| remove guest | `DELETE /v1/sponsorship/guests/{guest_id}` | none | empty, idempotent | `unauthorized`; `not_found` is success-equivalent |
| release (guest leaves) | `DELETE /v1/sponsorship/self`, optional query `moved=1` | none, guest admission header | empty | `unauthorized` |

Rules. (1) A live guest's admission secret is accepted, for as long as the grant is live, **only** for creating queues, key pools, descriptors and introduction services, counted against the grant's resource budget (12 in all); owner-only features (blob spool, recovery store, channel watch, media, sponsorship itself) never accept it. The one addition is push for the guest's own mailboxes (rule 9). (2) A queue, key pool or descriptor made under a guest admission is bound to the guest at creation and gets the guest quotas (64 items, 1 MiB stored, 32 KiB per deposit, 8 deposit capabilities, retention 7 days). (3) The grant lasts 30 days and is not renewable. (4) Removal and expiry follow R-266: for at least 30 days the Home keeps accepting deposits and serving drains for the guest's existing mailboxes, creates nothing new, and answers deposits with a typed `moved` once a successor route is published. (5) A pass is bound to one redemption: a second `redeem` with the same pass and the same `admission_hash` is idempotent, with a different hash `spent_token`. (6) The Home stores only hashes (of passes and admission secrets) and counters; it never learns an account, device or name. (7) Binding of rule 4 (added 2026-12-21, R-266, PC-D06): the place ends at the earliest of removal, release and `expires_at`, and the guest's queues close 30 days after that end. Until then every successful drain of such a queue carries the transport header `OM-Mailbox-Closes-At: <unix seconds>` (exposed to browsers; only the receive-capability holder sees it), which is the closure announced through the mailbox. A release with `moved=1` says the guest finished setting up elsewhere and has already published its new route to its contacts through its own signed RelaySet; from then on a deposit with a good capability is answered `moved` with no detail (a forged capability still gets the answer a full queue gets). A `moved` from this Home carries no replacement locator or proof, so there is nothing to follow: the sender keeps the message and moves it to the next route the contact gave it (section 4: never followed blindly). After the 30 days the queue retires (ADR-0229 section 3) and answers `revoked`, the typed closed answer. Only the end of the guest that made a resource closes it (for a key pool, descriptor or introduction service, the guest that last wrote it): another guest that was merely counted for its address closes nothing. (8) The same floor closes the guest's other resources (added 2026-12-22): for at least 30 days after the place ends, its key pools, descriptors and introduction services work unchanged and no announcement is made for them. After it a key pool answers `revoked` and drops its bundles and fetch capabilities (the tombstone is swept after the 7-day retry horizon); a descriptor becomes the store's ordinary revoked tombstone; an introduction service issues no ticket, accepts no request and keeps nothing. A resource the owner, or a later guest, has written since with its capability is not closed by the earlier guest's end. (9) Message alerts (added 2026-12-31, optional feature `om.relay.push.guest.v1`, only with `om.relay.push.v1`): a live guest's admission secret is also accepted for `PUT /v1/push/subscription`, with the receive capability of the mailbox as for the owner. A guest holds at most `guest_push_subscriptions` registrations (12), counted apart from the owner's, and they share one registration's pushes a day (`push_per_day`). A registration never outlasts the grant. All of them are deleted when the place ends or its request is turned down, without the 30-day floor, and the Home checks that the place is live before it sends. A Home without the feature answers `unauthorized`.

**Unapproved places (ADR-0453).** `POST /v1/sponsorship/passes` may carry `"unapproved": true`. A guest who redeems such a pass
stops counting against the guest limit and can create nothing new one day after redemption, unless kept. Nothing it has is
closed. `POST /v1/sponsorship/guests/place {"cap": base64url deposit capability, "keep": bool}` (the owner's admission or one of
the owner's devices) names the guest by a deposit capability of a queue it made: `keep: true` keeps the place, `false` ends an
unkept one at once. `204` also when the capability names no guest's queue. A Home from before this answers `not_found`.

### 3.5 Usage read (ADR-0356, feature `om.relay.usage.v1`)

A Home that counts its own use advertises `om.relay.usage.v1`. The figure is the Home's own accounting of the current UTC day; the Home holds no provider credential to ask anyone else.

| Operation | Binding | Body | Answer | Failures |
|---|---|---|---|---|
| read usage | `GET /v1/relay/usage` | none | JSON, `Cache-Control: no-store`: `{ state, billable_overage, budget_remaining, window_starts_at, resets_at, metrics: [{ name, used, ceiling }], more_metrics, profile }` | `unauthorized`; `not_found` where the Home does not count |

Rules. (1) Owner-only. A Home with owner admission takes only the owner's admission secret (`om-admission`); a guest's admission secret or queue capability is refused. A Home without admission takes the admin capability of any queue it holds as `Authorization: Bearer` (section 3.1). (2) `state` is `healthy`, `soft` (from 80% of the worse metric's ceiling), `hard` (from 97%) or `unknown`. As the worse metric rises, the Home holds work back in steps (amended 2026-12-21, ADR-0356): from 80% optional extras it can identify (none today: a sealed deposit cannot be told from a message); from 90% also blob puts and queue creation that is not made under a live guest admission (section 3.4; a guest's first setup after an invite); from 97% also new deposits, introduction requests and every queue creation. Held work is answered `quota`, detail class 3, `hard = true`, and the sender keeps it and retries after `resets_at`. The pages of a publication mirror (section 9) are held first: reads from 80% and writes from 90%, never a delete. Drains, acks and every other read are always served, so the last 3% stays the owner's. The steps are implementation parameters, not protocol constants; a reader learns the step from `metrics`, not from `state`. `billable_overage` is `never` and `budget_remaining` is 0 for these request allowances, which have no paid resource; call media past its free allowance (ADR-0304) is the owner's separate setting and is not reported here. (3) `metrics` holds `worker_requests` and `durable_object_requests` per UTC day. `more_metrics` (added 2026-12-22, same entry shape) holds `rows_written` per UTC day and `stored_bytes`, the bytes held now, which does not reset. They are kept apart because a reader of `metrics` refuses a name it does not know; a reader of `more_metrics` skips one. Names and the free-plan ceilings the Home measures against are implementation parameters, not protocol constants. `rows_written` joins the steps of rule 2 like the request figures. `stored_bytes` joins them for what it can protect (from 90% uploads and the queue creation held there, from 97% also new deposits, introduction requests and every queue creation) and stays until data is removed, not until `resets_at`; drains and acks are never held, since they free space. Both can read low: an object reports its rows in batches and its size in steps (ADR-0356). (4) A Home may batch its count. It answers this read with everything the answering copy has seen, and counts every request at once from `soft`. A copy that stops before sending may lose a small tally, so while `healthy` the figure can read slightly low; the provider's own limit stays the backstop. The reference Home's batch (16 requests or 30 seconds) is a benchmarked operational value, not a protocol constant (ARCHITECTURE_RESOLUTIONS Q-022). (5) The JSON body is a departure from the CBOR rule for protocol bodies, recorded as D29 in the relay status; the shape is defined once in `@om/home-wire` (`parseUsageState`), and a reader treats anything else as `unknown`.

### 3.6 Release read (ADR-0358, feature `om.relay.release.v1`)

A Home with owner admission advertises `om.relay.release.v1` and tells its owner which signed relay release it runs, so the owner's app can offer a newer one.

| Operation | Binding | Body | Answer | Failures |
|---|---|---|---|---|
| read release | `GET /v1/relay/release` | none | JSON, `Cache-Control: no-store`: `{ version }`, `major.minor.patch` as in the signed relay manifest | `unauthorized`; `not_found` where the Home has no owner admission or predates this read |

Rules. (1) Owner-only: the owner's admission secret in `om-admission`; a guest's admission secret is refused. (2) The version never appears in `ProviderCapabilities` or any other public answer, so nobody can search for Homes that are behind on updates. (3) It is the Home's own statement, useful for offering an update and never evidence of integrity: a reader makes no trust, floor or interoperability decision from it. (4) Another implementation may omit the feature. (5) The JSON body is recorded as D159 in the relay status, on the same ground as D29.

### 3.7 Device admissions (ADR-0377, feature `om.devices.v1`)

A Home with owner admission and the guest registry advertises `om.devices.v1` and the limit `max_device_admissions` (16). It lets one person's linked devices share the Home, each with an admission secret of its own. A device makes its secret itself; only `admissionHash` of it reaches the Home, brought by the holder of the Home's main secret (a secret whose hash the deployment lists).

| Operation | Binding | Body | Answer | Failures |
|---|---|---|---|---|
| admit device | `POST /v1/devices` | JSON `{ admission_hash }`, 64 lowercase hex digits | empty; a repeat is answered alike | `unauthorized`; `quota` (16 live); `revoked` (this hash was removed before) |
| list devices | `GET /v1/devices` | none | `{ devices: [{ admission_hash, admitted_at, state }] }`: no names (the Home has none) | `unauthorized` |
| remove device | `DELETE /v1/devices/{admission_hash}` | none | empty, idempotent, also for an unknown hash | `unauthorized` |

`not_found` on any of them: the Home predates the feature or does not offer it.

Rules. (1) All three need the main secret; a device admission is refused. (2) A live device's admission secret is accepted, in the same `om-admission` header, for the owner's everyday acts, with the owner's ordinary limits: creating queues, key pools, descriptors and introduction services; storing blobs; registering push; creating a recovery record or inbox; writing and deleting publication pages; TURN leases and forwarding rooms; minting guest passes; the usage and release reads. (3) It is refused for: device admissions, listing and removing guests, and the media setting. (4) From removal on, the secret creates nothing, its unredeemed guest passes are void, and queues made under it answer a deposit with a good capability `moved`, without detail or a replacement locator (section 4). Those queues can be drained until 30 days after the removal, announce it as in section 3.4 rule 7, and then retire. Key pools, descriptors and introduction services last written under it close as in section 3.4 rule 8. (5) A removed hash is not admitted again; it is forgotten 60 days after removal, when all it made has closed. (6) The hash is public, not a capability, so it may appear in a path. (7) The Home stores hashes, times and which resources each admission made. It learns no account, device identifier or name, and an admission is no evidence of who holds it: only the account's own signed state says which devices are the person's.

### 3.8 Home clock (ADR-0449)

`GET /v1/time` answers `200` with `{"now": <Posix seconds>}` (`application/json`, `Cache-Control: no-store`). It takes no
body, no capability and no query, and is not a capabilities feature: a client that gets `404` treats the Home as one that
cannot say. A Home's time is never authority and never adds elapsed time to any timer (ADR-0131 section 6, ADR-0147). A
contact reads its own Home's only to limit the closed time it counts for someone's recovery wait.

## 4. Error behavior

Errors are structured `HomeError` values from [`spec/registries/om-home-errors.json`](../registries/om-home-errors.json). A client may retry only errors
whose registry entry says `retryable=true`. `moved` is never followed blindly: its signed forwarding/continuity proof
is verified before route replacement. `quota` includes whether the limit is hard-free-tier or potentially billable.
Unknown error codes are treated as non-retryable protocol failure.

## 5. Idempotency and replay

Mutating requests carry a random 128-bit `request_id`. Providers retain enough recent operation ids to make duplicate
requests idempotent for the operation's advertised retry horizon **across provider process restart**. A duplicate with
the same `request_id` and same authenticated operation fingerprint returns the already-determined semantic outcome or
resumes the same operation; the same `request_id` with different operation bytes/context is `invalid_request`. A client
that times out after transmitting a mutation treats the outcome as unknown and exact-retries/reconciles with the same
`request_id`; it does not mint a second semantic mutation merely because the response was lost.

Idempotency never converts an invalid authorization into a valid one. Deposit/message/blob payload ids are content- or
sender-defined opaque ids and do not expose AccountID. Operation-specific rules may require stronger replay identities
(for example sealed-delivery tuples); those stronger rules remain authoritative.

## 6. Provider portability

All durable provider-held protocol objects are signed/encrypted so another conforming Home can store them without
reinterpretation. Migration changes locators/capabilities, not AccountID, ConversationID, authority or cryptographic
floors. A Home may return `moved` only with cryptographically verifiable replacement information appropriate to the
object type.

## 7. Conformance ownership

[`docs/architecture/providers/PROVIDER_CONFORMANCE_SUITE.md`](../../docs/architecture/providers/PROVIDER_CONFORMANCE_SUITE.md) targets this API. V-020 must exercise request-auth
separation, typed error handling, migration, sponsor overlap, quota semantics and a non-cloud second implementation
before `provider_reference` is authorized.

## 8. RecoveryStore extension (ADR-0201, feature `om.recovery.store.v1`)

Additive: no row or text above changes, and a Home that does not advertise the feature is unaffected. The feature is advertised in
`ProviderCapabilities.features`, together with `recovery_scope_id` and the limits of section 8.4 in `limits`.

### 8.1 Binding of the three frozen RecoveryStore operations

| Operation | Binding detail added |
|---|---|
| RecoveryRecord put | `PUT /v1/recovery/records/{opaque_locator}`. `opaque_locator` is the 32-byte digest value of `DS-HASH(OM-RECOVERY-RECORD-LOCATOR-v1, read_cap)`, base64url without padding. The `recovery_record_write_cap` is `Authorization: Bearer <base64url>` (section 3.1). The body is the frozen `RecoveryRecordPutRequest`; its bytes are a `RecoveryRecordEnvelope` (type 35), at most 1,048,576 bytes, checked before the body is decoded. **Create** (no record at the locator) sends `If-None-Match: *`, needs the Home's owner admission as any other resource creation does, and binds `SHA-256(write_cap)` to the locator. **Replace** sends `If-Match: "<base64url SHA-256 of the stored envelope bytes>"` with the bound write capability; a mismatch is `stale_generation`. Failures: `unauthorized`, `quota`, `payload_too_large`, `stale_generation`, `rate_limited`, `admission_denied`. |
| RecoveryRecord get | `GET /v1/recovery/records/{opaque_locator}`, no HTTP body (its `request-id` is the optional `OM-Request-Id` header). The `recovery_record_read_cap` is `Authorization: Bearer`; the Home checks that its hash equals the locator. The response is the frozen `RecoveryRecordGetResponse` with an `ETag` of the same value `If-Match` takes. Failures: `unauthorized`, `not_found`, `rate_limited`, `retryable`. A wrong capability and an unknown locator are answered alike (`not_found`). |
| RecoveryRecord delete (new) | `DELETE /v1/recovery/records/{opaque_locator}`, `recovery_record_write_cap`, idempotent (`not_found` is success-equivalent). Used after custody rotation. |
| RecoveryRequest fan-out | `POST /v1/recovery/requests`, body the frozen `RecoveryRequestFanout`. See 8.2. |

### 8.2 Recovery inbox, fan-out and veto board

A **recovery inbox** is a bounded store of signed recovery objects for one account at one Home. Its index is
`inbox_id = DS-HASH(OM-RECOVERY-INBOX-ID-v1, account_id)` (digest value, base64url). It is read only with a `recovery_inbox_cap`: 32 random bytes minted by a
controller device, held by the account's controller devices (in the RecoveryKit), and **not** derived from RecoveryRoot, so a RecoveryRoot holder cannot read it.
The capability is a provider-resource capability (section 3.2): it proves nothing about the account.

| Operation | Reference binding | Auth | Body | Failures |
|---|---|---|---|---|
| inbox register | `PUT /v1/recovery/inbox/{inbox_id}` | `recovery_inbox_cap` in body key 2; creation also needs owner admission | `RecoveryInboxRegisterRequest -> Empty` | `unauthorized`, `quota`, `admission_denied` |
| fan-out | `POST /v1/recovery/requests` | `recovery_auth` (see below) | `RecoveryRequestFanout -> Empty` | `invalid_request`, `payload_too_large`, `rate_limited` |
| veto post | `POST /v1/recovery/vetoes` | `recovery_auth` (see below) | `RecoveryVetoPostRequest -> Empty` | `invalid_request`, `payload_too_large`, `rate_limited` |
| inbox drain | `POST /v1/recovery/inbox/{inbox_id}/drain` | `recovery_inbox_cap` | `RecoveryInboxDrainRequest -> RecoveryInboxDrainResponse` | `unauthorized`, `rate_limited` |
| inbox ack | `POST /v1/recovery/inbox/{inbox_id}/ack` | `recovery_inbox_cap` | `RecoveryInboxAckRequest -> Empty` | `unauthorized`, `not_found` is success-equivalent |
| veto read | `GET /v1/recovery/requests/{request_digest}/vetoes` | `public_read` | `RecoveryVetoListResponse` | `rate_limited` |

**`recovery_auth` here is a shape check, not trust.** The Home holds no recovery key and reads no account state (it stays a dumb store). It decodes
the signed object's outer envelope and its body only to check type, version, sizes and the `account_id` (fan-out and veto post) and, for a veto,
`request_digest`; it never counts a signature as valid and never acts on one. Every consumer verifies the signature against its own pinned
`AccountControlState` and `RecoveryPolicy`, so a forged object can fill space but never authorize anything.

- **Fan-out** appends the signed request to the inbox of `account_id` if one exists, de-duplicated by `SHA-256` of the request body inside the envelope; a duplicate is accepted and changes nothing.
  The Home answers identically whether or not an inbox exists (no account enumeration), and the answer carries no time.
- **Veto post** is accepted only when the inbox holds a request whose digest equals the veto's `request_digest`; otherwise it is answered like a success and dropped.
- **Drain** returns items in arrival order, each as `{item_id, kind, bytes}` with **no timestamp** (a Home is never a time source, ADR-0131). **Ack** removes by `item_id`.
- **Veto read** returns the stored vetoes for one request digest to anyone who knows the digest (it is a hash of the request, held by the recovering device and by every controller), at most 16.

Nothing the inbox holds is trusted, and nothing in it is needed for safety: a contact or controller that never sees a stored object still keeps its pinned head
and waits its own interval (ADR-0190). The inbox is a convenience path for live controllers, with the in-session and contact paths of ADR-0190 unchanged.

### 8.3 Metadata

The Home learns what it learns for an ordinary mailbox, plus: the locator and capability hashes of a record, the record size **bucket** (four values, section 8.4), the times of writes,
`inbox_id`, and, at fan-out only, the `account_id` and the fact of a recovery attempt (declared `recovery_attempt`, never `no_by_design`). It stores no network address and no
`DeviceID`, returns no timestamp, and cannot read a record, a capability's owner or a contact.

### 8.4 Limits (implementation parameters, advertised in `ProviderCapabilities.limits`; never protocol constants)

| Parameter | Default profile | Personal profile |
|---|---|---|
| `max_recovery_record_bytes` | 1,048,576 | 1,048,576 |
| `max_recovery_records` | 16 | 4 |
| `max_recovery_inboxes` | 16 | 4 |
| record put per write capability | burst 6, refill 1 per 600 s | same |
| record get per locator | burst 10, refill 1 per 30 s | same |
| failed record get (wrong capability or unknown locator), whole Home | burst 30, refill 1 per 10 s | same |
| distinct requests per inbox, rolling 24 h | 3 | 3 |
| pending items per inbox | 8 requests, 32 vetoes (at most 16 per request digest) | same |
| veto posts per inbox per class, rolling hour (ADR-0239) | 8 public; 8 controller (at most 16 in total) | same |
| fan-out and veto posts, whole Home | burst 10, refill 1 per 60 s | same |
| inbox drain per inbox | burst 20, refill 1 per 5 s | same |
| veto read per request digest | burst 10, refill 1 per 10 s | same |
| signed request or veto, bytes | 16,384 (the registry maximum of types 4 and 5) | same |
| inbox item retention | 14 days (`maxRetentionSeconds`) | same |
| record retention without a replace or refresh | 400 days | same |
| inbox retention without a register | 400 days | same |

A full inbox, or one that already took its distinct requests of the day or its vetoes of the hour, **keeps what it holds and drops the new item, answered like a success**, so that a poster learns nothing about whether an inbox exists; it never evicts an item it already holds. Only the Home-wide limits answer `rate_limited` (with `retry_after_seconds`), because they do not depend on an inbox.

### 8.5 Epoch inboxes, refresh and veto board pacing (ADR-0226)

The epoch inbox identifier is the 32-byte value of `DS-HASH(OM-RECOVERY-INBOX-ID-v2, OM-CBOR [account_id, recovery_epoch])`.
The Home uses the epoch in the signed object to find its inbox. Registration, drain and acknowledgement use the same opaque path.
An exact fan-out retry retains its request ID. A refresh sends the same signed bytes with a new request ID. A Home renews a
retained inbox item at most once per 24 hours, keeping its ID and position. A refresh of an acknowledged request can recreate
the item once per 24 hours without consuming another distinct-request slot.

A veto post can supply the inbox capability as an authorization bearer. A matching capability uses the reserved controller
class. Other posts use the public class. Both receive the same response. Reads return the controller class before the public
class in the same list format, bounded by 8 controller entries and 16 public entries. The respective advertised limits are
`recovery_pending_controller_vetoes_per_request` and `recovery_pending_vetoes_per_request`.

For board reads, a Home uses a secret-keyed mapping of the request digest to one of 256 token buckets. Each bucket admits a
burst of 10 reads and refills one token every 30 seconds. The same pacing applies to all digests.

## 9. Publication mirror (ADR-0365, feature `om.publication.mirror.v1`)

Optional. It keeps the public logs of the owner's channels so that readers who hold a channel link can fetch them. A Home
offers it only with owner admission. A Home that does not list the feature, including one from before it existed, cannot
host a channel; a client checks the capability document before it offers to make one.

The Home treats page bytes as opaque. It parses nothing, verifies no signature and is never authority for them: a reader
checks every object against the pin of its link and the Publication rules.

### 9.1 Addresses and pages

A publication is named by its 32-byte `PublicationID`. It has one `control` log and one `posts` log per signing key, named
by the 32-byte key reference (SHA-256 of that segment's public key). Both 32-byte values are written base64url without
padding, in canonical form. A log is a sequence of pages numbered from 0. A page is at most 65,536 bytes and is a CBOR
sequence (RFC 8742) of byte strings, one per log entry, in log order. An entry is never split, so appending an entry only
extends a page or starts the next one.

The `control` log holds the genesis `AccountControlState`, its device credential, then each signed
`PublicationControlState`. A `posts` log holds the segment's public key, then its signed events. A **photo** of a post
(ADR-0452) is a log of its own, named by the `ciphertext_digest` of its `attachment-ref`; its entries are the encrypted
photo cut into pieces.

| Operation | Who | Answer |
|---|---|---|
| `GET /v1/publications/{id}/{log}/{page}` | anyone | `200` `application/cbor-seq` with `ETag`; `304` when `If-None-Match` is that ETag; `not_found` |
| `PUT /v1/publications/{id}/{log}/{page}` | owner | `204` with the stored page's `ETag` |
| `DELETE /v1/publications/{id}` | owner | `204` |
| `DELETE /v1/publications/{id}/{log}` | owner | `204`; removes one log other than `control` (ADR-0452). A Home from before it answers `not_found` |

The `ETag` is the base64url SHA-256 of the page bytes.

### 9.2 Reading

A read asks for no cookie, account or follower identifier, and the Home looks at none and stores nothing about the reader.
It learns what any HTTP server does: the network address and the time of a request. An absent page, an absent publication
and a deleted one are all `not_found`.

### 9.3 Writing and deleting

A write or delete needs both the owner's admission (`om-admission`; a guest's secret is refused) and the publication's
32-byte publish capability in `Authorization: Bearer` (section 3.1). The first successful write claims the publication for
that capability; the Home stores only its hash. The request carries no `request_id`: a write is made idempotent by the
page bytes themselves.

Each log is also claimed by the capability that first wrote it, and only that capability writes it afterwards. A new
`posts` log of an existing publication may be claimed by another capability, so that a person's second device can keep its
own log beside the first; the `control` log stays with the publication's capability
([ADR-0444](../../decisions/ADR-0444-several-people-post-in-a-channel-from-their-own-beacons.md) amendment 2026-12-30).

- The stored page, or a leading part of it, sent again succeeds and changes nothing.
- The last page of a log may be replaced by bytes that begin with it and go on.
- A new page must be the next one of its log.
- Anything else is `stale_generation`, including different bytes at a position already written. The writer reads the log
  again.

Removing one log takes away its pages and frees their bytes; it leaves no tombstone and is idempotent; it needs the
capability that claimed that log, or the publication's first. A delete of the publication needs the publication's capability
or one that claimed a log. It removes every page and leaves a tombstone, also for an id nothing was written to. A later write under that id is
`revoked`, whatever capability it carries. Deleting again succeeds. A wrong capability is `unauthorized`.

### 9.4 Bounds and free use (implementation parameters, advertised in `ProviderCapabilities.limits`)

| Limit | Value | Past it |
|---|---|---|
| publications per Home (`max_publications`), deleted ones not counted | 10 | `quota`, detail class 4 |
| page bytes per publication (`max_publication_bytes`) | 64 MiB (16 MiB before ADR-0452) | `quota`, detail class 4 |
| one page (`max_publication_page_bytes`) | 65,536 bytes | `payload_too_large` |
| reads per publication, all readers together (`publication_read_rate`) | burst 600, then 1 per second | `rate_limited` |

The read bucket is kept in memory, so it can start full again after the Home restarts. When the Home's free use (section
3.5) reaches 80%, page reads are answered `quota`, detail class 3; from 90% page writes too. A delete is never held.

### 9.5 Followers (ADR-0365 amendment 2026-12-30)

A follower's device may keep one entry per channel under a 32-byte id it makes at random for that channel alone, so that
the owner can count followers. The id names no account or device and is not reused for another channel.

| Operation | Who | Answer |
|---|---|---|
| `PUT /v1/publications/{id}/followers/{follower}` | anyone with the link | `204`; `not_found` where the Home holds no such publication |
| `DELETE /v1/publications/{id}/followers/{follower}` | anyone who knows the follower id | `204` |
| `GET /v1/publications/{id}/followers` | owner (admission and publish capability) | `200` `{"count": n, "named": [[follower, sealed], …]}` |

The body of a `PUT` is empty, or a name sealed to the key in the control state's `om.publication.followers.v1` extension,
at most 2,048 bytes; the Home cannot read it. An entry not renewed for 45 days is dropped. A Home keeps at most 5,000
entries per publication (`quota`, detail class 4) and returns at most 500 sealed names. Writes are rate-limited like reads
and held like page writes. Deleting the publication removes the entries. Anyone with the link can add entries, so the
count is an estimate and never authority.

### 9.6 Channel watch (feature `om.relay.watch.v1`)

Optional, offered only with `om.relay.push.v1`. A device asks its **own** Home to look at channel pages on other Homes
while the app is closed, and to send the device's push endpoint the empty push of ADR-0210 when one has grown.

`PUT /v1/push/watch`, owner admission (or one of the owner's devices; never a guest), body
`{"endpoint": "…", "watches": [{"base": "…", "publication": "<64 hex>", "log": "control" | "<64 hex>", "page": n, "etag"?: "…", "more"?: true}]}`,
at most 48 watches. It replaces that endpoint's list; an empty list ends the watch. The answer is that of a push
registration, and a watch lapses with it.

- `base` is `https` on the default port with a public-looking host name; the Home adds only the page path of 9.1, follows
  no redirect, reads at most 65,536 bytes and parses nothing.
- About every 30 minutes the Home reads each page with `If-None-Match`; with `more`, or a page over half full, also the
  next page. An absent page that appears counts as grown. It wakes once per change.
- The watched Home sees requests from the watching Home: the platform may name the watching Worker in them (Cloudflare's
  `CF-Worker` header). A client says so before it turns on alerts for someone else's channel.

## 10. Group queue (ADR-0332, ADR-0420, feature `om.room.fanout.v1`)

Optional. It is one queue per group, on the Home the group's admin chose: a sender writes one copy and every device of the
group reads it, so a large group does not cost the sender one upload per device. A Home offers it only with owner
admission. A Home that does not list the feature cannot hold a group queue; a client checks the capability document first.

The Home treats an item as opaque bytes. They are sealed under a key of the group that the Home never holds, so it parses
nothing and is no authority for them. It learns how many devices the group has and when they write and read, never who
they are or what is said (METADATA_THREAT_MODEL section 6; the group says so to its members).

A queue is named by 32 random bytes, written base64url without padding, in canonical form. It has three kinds of bearer
capability, each 32 random bytes, stored only as hashes (section 3.1): one **registration capability**, held by the devices
that may add and remove the group's devices, and per device one **read** and one **write** capability. A device is named to
the Home only by a random 16-byte **handle** its registrar chose, so that whoever may register can also revoke it.

| Operation | Binding | Auth | Body -> answer |
|---|---|---|---|
| make queue | `PUT /v1/rooms/{room}` | owner admission and registration cap | empty -> `204`; the same cap again succeeds, another is `unauthorized` |
| remove queue | `DELETE /v1/rooms/{room}` | registration cap | `204`, idempotent |
| rotate registration | `POST /v1/rooms/{room}/registration` | registration cap | `{0: 1, 2: new_cap}` -> `204`; the new cap again succeeds (a retry) |
| register devices | `POST /v1/rooms/{room}/devices` | registration cap | `{0: 1, 2: [1*64 {0: handle, 1: read_cap, 2: write_cap}]}` -> `204`; a handle registered again gets the new caps and loses the old |
| revoke devices | `POST /v1/rooms/{room}/devices/revoke` | registration cap | `{0: 1, 2: [1*64 handle]}` -> `204`, idempotent; their sockets close |
| write an item | `POST /v1/rooms/{room}/items` | write cap | `application/octet-stream`, at most 133,000 bytes -> `{0: 1, 1: seq}`; the same bytes again, while held, answer the same `seq` |
| read | `GET /v1/rooms/{room}/items/after/{seq}` | read cap | `{0: 1, 1: [*[seq, bytes]], 2: more, 3: head, 4: floor}`: items after `seq`, oldest first, at most 256 items or 1 MiB (at least one) |
| socket | `GET /v1/rooms/{room}/wake` (WebSocket, subprotocol `om-room.v1`) | read cap as first frame `{0: 1, 1: read_cap}` | `{0: 1, 1: 1, 2: head}` once authenticated, then `{0: 1, 1: 2, 2: seq, 3: bytes}` for each new item; `ping` is answered `pong` |
| set doorbell | `PUT /v1/rooms/{room}/doorbell` | read cap | `{0: 1, 2: relay_uri, 3: deposit_cap}` -> `204` (ADR-0332 rule 6). `relay_uri` is this Home's own origin or an `https:` address ending in `/`, with no user, query or fragment |
| clear doorbell | `DELETE /v1/rooms/{room}/doorbell` | read cap | `204`, idempotent |

An unknown queue and a wrong capability are both `unauthorized`. Socket close codes are those of the wake channel. A newer
socket of the same device replaces the older. `head` is the newest sequence ever given; `floor` is the oldest still held
(`head + 1` when empty), so a device whose cursor is below `floor - 1` knows items expired before it read them.

| Limit (`ProviderCapabilities.limits`; implementation parameters) | Value | Past it |
|---|---|---|
| queues per Home (`max_rooms`) | 10 | `quota`, detail class 4 |
| devices in all queues (`max_room_devices`) | 2,000 | `quota`, detail class 1 |
| one queue's held bytes and items (`max_room_bytes`, `max_room_items`) | 32 MiB, 16,384 | `quota`, detail class 2 |
| retention (`room_retention_seconds`) | 7 days | the item is gone |
| writes per write cap | as deposits: burst 30, then 1 per second | `rate_limited` |
| reads per read cap (`room_read_rate`) | burst 10, then one per 1,440 s (about 60 a day) | `rate_limited` |

The buckets are kept in memory. A queue nobody wrote to or read for 400 days is removed. As the Home's free use (section
3.5) rises, a new queue and new devices are held from 90% and writes from 97% (`quota`, detail class 3, `hard = true`), as
for new queues and new messages; reads, revocations and removal are never held. A sender whose write is refused delivers to
each device itself (ADR-0332 rule 5).

**Doorbells (ADR-0332 rule 6).** A device that asked is rung when something newer than it has seen is written and it has no
open socket: the Home sends `POST {relay_uri}v1/relay/deposit` with a `RelayDepositRequest` whose envelope is a profile-1
`SealedDeliveryEnvelope` of random bytes expiring in a day. The device's Home treats it as any delivery; no key opens it, so
the device drops it. A device has seen an item it wrote, read, or had pushed over a socket. At most one ring an hour and
eight a day per device (operational values), and none again until something newer is written. An answer of 401, 404 or 410
removes the doorbell. Revoking a device removes its doorbell.


## 11. Storage pool objects (ADR-0419, ADR-0425, feature `om.pool.v1`)

Optional. The Home keeps the sealed objects of its owner's storage pool in an object store the owner added (the reference
Home: their own R2 bucket, bound as `OM_STORE`). It is offered only where the Home has owner admission and such a store.
Kept objects have no expiry and no capability of their own: every call needs the owner's admission or that of one of the
owner's devices, and never a guest's. The Home sees names, lengths and times, never a file name, a type or a key.

`pool` is 64 lowercase hex digits. `id` is 32 hex digits for a list (the writer) and 64 for a piece (the BlobID).

| Operation | Binding | Body -> answer |
|---|---|---|
| list pools | `GET /v1/pool` | `{"pools": [pool]}` |
| list objects | `GET /v1/pool/{pool}/{list or piece}` | `{"objects": [{"id", "size"}]}` |
| store or replace | `PUT /v1/pool/{pool}/{list or piece}/{id}` | the bytes, at most `max_pool_object_bytes` -> `204` |
| read | `GET /v1/pool/{pool}/{list or piece}/{id}` | the bytes; `not_found` |
| delete | `DELETE /v1/pool/{pool}/{list or piece}/{id}` | `204`, idempotent |

`ProviderCapabilities.limits` carries `max_pool_bytes`, `max_pool_object_bytes` and `max_pool_objects` (implementation
parameters). Past the first or the last a store is refused with `quota`, detail class 4, and nothing is removed to make
room. An upload is held like a blob put when the day's free use runs low; reads and deletes are never held. A device
checks what it reads against the pool's own seals and digests, so the Home is trusted only to keep the bytes.

## 12. Review and tester links (ADR-0461, feature `om.review.links.v1`)

Optional, and **off unless the deployment sets `OM_REVIEW=1`**: it is meant for a Beacon kept only for store review and
testing, never for a person's own Beacon. It also needs owner admission and the guest registry. Where it is off, every
path below answers `not_found` and the feature is not listed.

A link makes throwaway accounts without a sign-up. Each account is a **tester**: its device makes its own 32-byte
admission secret, as a guest does, and only `admissionHash` of it reaches the Beacon.

| Operation | Binding | Body | Answer | Failures |
|---|---|---|---|---|
| owner page | `GET /review` | none | a self-contained HTML page that calls the operations below | `not_found` |
| make link | `POST /v1/review/links` | JSON `{ label, expires_at?, limit? }`: `expires_at` absent means 14 days, `null` none; `limit` is 2 to 100 live accounts, 20 if absent | `{ id, token }`: the token is 32 random bytes, base64url, shown once | `unauthorized`, `quota` (16 live links), `expired` |
| list links | `GET /v1/review/links` | none | `{ links: [{ id, label, created_at, expires_at, limit, live, state }] }` | `unauthorized` |
| revoke link | `DELETE /v1/review/links/{id}` | none | `204`, idempotent | `unauthorized` |
| redeem | `POST /v1/review/redeem` | `{ token, admission_hash }` | `{ tester_id, expires_at, limits }` | `unauthorized` (unknown token), `expired`, `revoked` |
| own state | `GET /v1/review/self` | tester admission | `{ state: "live" or "ended", expires_at }` | `unauthorized` |

Rules. (1) Making, listing and revoking take the Beacon's main secret; a device, guest or tester admission is refused. The
Beacon keeps only the SHA-256 of a token. (2) A tester admission is accepted, for as long as the account is live, to create
queues, key pools, descriptors and introduction services (24 in all, queues with the guest quotas of section 3.4 rule 2),
and to store files, register push and take a call relay lease. It is refused for everything else: passes, devices, guests,
recovery, publications, group queues, forwarding rooms, usage, release and settings. (3) An account lasts 7 days
(`OM_REVIEW_ACCOUNT_DAYS`, 1 to 30), never past its link's expiry. (4) At the link's limit a redemption ends the link's
oldest live account instead of being refused. (5) Revoking a link refuses new accounts and ends its accounts at once. (6)
An ended account creates nothing and counts against no limit; its queues, key pools, descriptors and introduction
services close as a guest's do (section 3.4 rules 7 and 8), after the same 30 days (R-266): the floor is not shortened.
Files an account stored stay until their own retention ends. (7) The app link is
`https://<app>/#test/<token>.<base64url of the Beacon's origin>`; the token is after `#`, so no web server receives it.
(8) The app makes **one** account per device: its two test profiles, Tester A and Tester B, share that admission secret, so they
share its 24 resources and end together. The app asks this Beacon alone while it holds a tester account.
