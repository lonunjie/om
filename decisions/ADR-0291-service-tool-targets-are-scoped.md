# ADR-0291 — A service's network fetch and Room proposal are bounded by targets the installation lists (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required.
- **Date:** 2026-12-12
- **Scope:** `services_bots` (ADR-0258) slice 5 broker, found by the slice 9 replay of the V-011 injection corpus against product code. No wire, registry or audited text changes. Off in every release (ADR-0268).

Built and tested in [`docs/reports/2026-12-12-services-injection-replay.md`](../docs/reports/2026-12-12-services-injection-replay.md).

SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md "Tool use and prompt-injection boundary" names the host tools `fetch_url_via_scoped_network_provider` and `propose_room_action`, and says no service receives unrestricted network or Room governance authority by default. The product broker granted each tool as a whole: a service granted the fetch tool could fetch any URL a model asked for while its invocation was untainted, and a proposal named no Room. Replaying the V-011 corpus showed both. The V-011 prototype already applied the rules below.

1. **A fetch names its URL and reaches only listed hosts.** The installation lists the hosts its network tool may reach, as exact lower-case DNS names; a wildcard, an IP literal or a single label is not a host. A fetch is allowed only for an `https` URL with no userinfo and no explicit port whose host is listed. Anything ambiguous (a backslash, a percent sign or an empty host in the authority, a trailing dot) is refused rather than parsed. A grant of the tool with no hosts reaches nothing. The taint and `plaintext_egress` rule is unchanged and applies after this check.
2. **A proposal names its Room and lands only in a scoped Room.** The installation lists the Rooms it acts in: its own Room for a full member, the invoked Room otherwise. A proposal is still only a proposal that the Room's own rules decide.
3. **Asking by name alone is refused.** A request for either tool without its target is refused, so a host cannot skip the check.
4. **The lists come from the installation.** The hosts and Rooms are part of what the user or Room approved at install time and are shown there; growing them is a capability change under the same human-approval rule as any added tool.
