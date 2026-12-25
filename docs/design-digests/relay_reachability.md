# Design summary: relay_reachability

<!-- sources: 3f62bba6a5c9f7f64edfced664615eaa9e40a0e724956b5191487eec1d37f2ce -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the cited section when a line touches your change. Route, mailbox and Beacon delivery code needs the originals in full.

## Addressing
- Relays route random opaque capabilities, never AccountID, username, phone, device name or group id; each relationship, device, route and provider gets its own, never reused. [RELAY_AND_DELIVERY_ARCHITECTURE §AccountID is not a network address; MULTI_RELAY_AND_DELIVERY_RESILIENCE §3; ADR-0012]
- Deposit and drain capabilities are separate secrets; capabilities are rotatable and revocable. [RELAY_AND_DELIVERY_ARCHITECTURE §2026-09-23 relay resolution; RELAY_AND_DELIVERY_ARCHITECTURE §Capability properties]
- A relay is not an identity, key or ordering authority: its order is not conversation order, it assigns no event identity, and it cannot force a crypto downgrade. [RELAY_AND_DELIVERY_ARCHITECTURE §Envelope rules; RELAY_AND_DELIVERY_ARCHITECTURE §Required conformance tests]
- Unknown senders only get the introduction endpoint with tight quotas. [RELAY_AND_DELIVERY_ARCHITECTURE §Introduction endpoint]

## Delivery
- Delivery is at-least-once: duplicates are safe (dedupe by authenticated EventID), ack and delete are explicit and retry-safe, retention is bounded. [RELAY_AND_DELIVERY_ARCHITECTURE §Envelope rules; RELAY_AND_DELIVERY_ARCHITECTURE §Queue model]
- Established 1:1 traffic is always sealed delivery; no clear-sender fallback. A missing or stale key queues, refreshes or fails visibly. A retry on the same route may repeat the same wrapper; another route needs its key, a fresh seal and a fresh delivery id. [RELAY_AND_DELIVERY_ARCHITECTURE §Mandatory sealed delivery for established 1:1 traffic; MULTI_RELAY_AND_DELIVERY_RESILIENCE §2.2]
- Each destination gets its own randomized outer wrapper; no identical ciphertext across relays. [RELAY_AND_DELIVERY_ARCHITECTURE §Group fanout correlation; MULTI_RELAY_AND_DELIVERY_RESILIENCE §5]
- Envelopes are size-bounded; large data goes to encrypted BlobStore objects. [RELAY_AND_DELIVERY_ARCHITECTURE §Envelope rules]
- Normal sending uses one healthy route and fails over without changing event identity; redundant sends are a deliberate exception. [MULTI_RELAY_AND_DELIVERY_RESILIENCE §4; ADR-0022]
- Limits are enforced at the relay, never only in the client. [RELAY_AND_DELIVERY_ARCHITECTURE §Abuse enforcement]

## RelaySet
- One per relationship, sent only inside its E2EE session, signed by an active, non-quarantined device of the recipient's current account state. [MULTI_RELAY_AND_DELIVERY_RESILIENCE §2.1]
- Version parent+1 naming the parent hash; effective set is highest version then smallest hash, never arrival order; a child before its parent waits. [MULTI_RELAY_AND_DELIVERY_RESILIENCE §2.1; REACHABILITY_AND_OBJECT_REPAIR §Hash-chain and concurrent-writer convergence]
- Migration overlaps: add, keep old until its `expires_at`, ack, retire; emergency removal also revokes the drain capability. [REACHABILITY_AND_OBJECT_REPAIR §Normal migration; MULTI_RELAY_AND_DELIVERY_RESILIENCE §2.1]
- Built renewal: 1:1 routes and delivery keys last 90 days, renewed at day 45 and re-sent until acked; group routes 30 days, renewed around day 15, old ones kept to their end. [ADR-0350 §Decision; ADR-0346 §Decision]
- If every known route is lost, recovery needs a configured rendezvous or a new contact exchange; never publish private capabilities to fix it. [REACHABILITY_AND_OBJECT_REPAIR §Catastrophic known-route loss; ADR-0075]

## Blobs
- BlobID and digest are stable; the location is a signed, replaceable record; moving copies the same ciphertext and never changes the message. A BlobStore declares no ownership. [REACHABILITY_AND_OBJECT_REPAIR §3; REACHABILITY_AND_OBJECT_REPAIR §4]

## Free-tier budget (the owner's own Beacon)
- The Beacon counts itself and holds work in steps: 80% quiet deposits (receipts); 90% photos, files and new queues; 97% new deposits and introduction requests. Held work gets `quota` with `hard`, and the sender keeps and retries it; drains, acks and reads are never held. [ADR-0356 §Amendment 2026-12-21; ADR-0356 §Amendment 2026-12-22]
- Only the owner can read usage; new figures go in `more_metrics` because shipped readers reject unknown names in `metrics`. [ADR-0356 §Decision; ADR-0356 §Amendment 2026-12-22]
- A paid path is not built and is the operator's decision. [ADR-0356 §Decision]

## Portability
- Cloudflare is one implementation; wire semantics are identical elsewhere and losing a relay never destroys history. [MULTI_RELAY_AND_DELIVERY_RESILIENCE §8; RELAY_AND_DELIVERY_ARCHITECTURE §Required conformance tests]
- A dedicated group queue is retired with its admin capability after the overlap ends and grant revocations are done: irreversible, storage released, only an address tombstone kept; a Home also retires long-idle ones. [ADR-0229 §Decision]
