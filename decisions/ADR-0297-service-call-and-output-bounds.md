# ADR-0297 — A service invocation's tool calls and a service's outputs per root invocation are bounded (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required.
- **Date:** 2026-12-12
- **Scope:** `services_bots` (ADR-0258) slices 5 and 6, in the broker and the automation module, and the `local_component` path that uses them (ADR-0287). No wire, registry or audited text changes. Off in every release (ADR-0268).

Built and tested in [`docs/reports/2026-12-12-services-call-and-output-bounds.md`](../docs/reports/2026-12-12-services-call-and-output-bounds.md).

SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md "Bot-to-bot / agent-to-agent loop safety" says hosts enforce a bounded hop and rate budget, and "Automation rules" lists rate and budget bounds, with no figures for what one invocation may do. The product had the hop limit and a per-rule rate window. A model told to call tools without end, or to post the same thing again and again under one trigger, was bounded only by the rate window. The V-011 prototype applied the figures below.

1. **Eight tool requests per invocation.** One invocation makes at most 8 requests of the broker. Refused requests count, so a model spamming refused tools stops too. A new invocation starts again.
2. **Three outputs per root invocation.** Under one root invocation a service posts at most 3 outputs. This is in addition to the per-rule rate window and the hop limit.
3. **No repeated output under one root.** A service never posts the same output twice under one root invocation. An event's identity for this purpose is its conversation, kind and body, so a new event id or clock does not make a repeat new.
4. **Bounded memory.** The host remembers the last 256 root invocations per service and forgets the oldest first. A forgotten root is still bounded by the hop limit and the rate window.
5. **Local only.** These counters live on the host that runs or mediates the service. They are not on the wire and are not synced.
