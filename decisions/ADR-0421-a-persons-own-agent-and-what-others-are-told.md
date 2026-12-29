# ADR-0421 — A person's own agent, and what other people are told

- **Status:** Accepted (design only; nothing is built). No release and no security claim.
- **Date:** 2026-12-28
- **Decided by:** operator, 2026-12-28: "I think we should just allow the user to voluntarily let others know if bots or
  agents handling the messages. Make that the default though, that bot/agent activity is noted. Maybe by a label or an
  icon?" and "Users should know that any message they send to others are those others' property now. They could record
  it, have agents process it, report it to authorities, etc." After the three loosenings and the dropped cloud-AI rule
  were listed back: "I agree with those changes. It's just being realistic since we cannot really enforce the fact that
  agents can easily control even the browser now."
- **Amends:** ADR-0095 ("remains visibly service-authored"), ADR-0124 rule 2 and ADR-0129 rules 2, 3, 5 and 9 (for the
  cases below only), ADR-0132 rule 4, and the text of
  [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../docs/architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md)
  and
  [`SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md`](../docs/architecture/ecosystem/SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md).

## Context

The person wants AI agents to read and act on their account easily. OM cannot control what a recipient does with a
message: an agent can drive a browser, and a person can copy text into any AI. A rule or a button that suggests
otherwise promises protection OM does not give.

## Decision

### 1. The agent connection

A **personal agent** is a ServicePrincipal the person connects to their own account.

- It has its own ServiceID and key. It is **not** a linked device.
- It connects through a small program on the person's own computer that offers MCP and a local API.
- Access is chosen per chat: **read**, **draft**, **send after approval**, or **send freely**. A new agent gets no chat.
  Amended 2026-12-28 by the operator: a whole-account switch, off until turned on past a warning, gives every chat
  ([`ADR-0427`](ADR-0427-building-the-agent-connection.md) slice 6).
- It never gets device enrollment, recovery, account control or security settings.
- It has an expiry and an activity log, and one tap removes it.
- Connecting it needs the existing control-device RepresentationGrant, the notice on the person's other devices and
  the **Connected services** entry (ADR-0129 rules 4 and 7).

It is not a third cryptographic position and not a Room member. The program takes the chats the person granted from
the person's own OM on that computer. For this one case, ADR-0129 rule 3 ("no member device is ever a standing
forwarder for a service") does not apply.

### 2. The mark on messages

- What the person checked and sent is Account-authored and carries no mark, as before.
- What the agent sent without the person checking is ServicePrincipal-authored with `representation`, as before, and
  shows a label or small icon. The mark is **on by default and the person may turn it off**. Their contacts then see
  no mark on those messages.
- Authorship is not rewritten. Turning the mark off changes what is shown, not who signed.
- Themes and plugins still cannot hide or restyle the mark.

### 3. What the other person is told

This replaces the counterparty notice and the right to decline of ADR-0129 rule 5, for every representing service.

- Chat info says that an agent can read this chat for the person, or send in it. In a group, everyone sees the line.
- No pop-up, no notice before sending and no decline. The line stays when the mark is turned off.
- The line is reserved UI. It comes from conversation state, never from silent forwarding.

### 4. Sending chat text to an AI elsewhere

A personal agent may pass the chats the person granted to the AI the person chose, on their computer or in the cloud.
It needs no `plaintext_egress` policy and no `RelationshipPolicyConsent` from anyone else, in a 1:1 or a group.

Plugins, mini-apps, Room services, personal automations and other services keep the taint rule unchanged. A catalogue
plugin does not become a personal agent by holding a RepresentationGrant.

### 5. Saying it plainly

Connecting an agent, and Help, say that anyone you send a message to can keep it, have software or AI process it, or
report it, and that this agent can read the chats you pick and send them to the AI you use.

## What is enforced, and how

| Rule | Enforced by |
|---|---|
| The agent cannot enroll devices, recover or change the account | keys: its key is not a device or control key |
| What it sends by itself is signed as itself, not as the person | keys, for a program that holds only its own key |
| Which chats it gets; read, draft and approval limits; expiry | software: the person's own OM and the connector program |
| The mark and the chat info line | software: the person's own client publishes them |
| What happens to text the agent or a recipient already read | nothing; it cannot be taken back |

A different client, browser automation or copying gets round every software row. OM must not present them as
protection against the person who controls the computer.

## Open before building

1. How the agent's messages are carried (its own session and MLS leaf, or inside the person's device's), and whether a
   group's admins must add an agent that sends by itself, as they add a Room service today. Unchanged here.
2. Wire: how the mark-off choice and the chat info record reach other clients. The services wire is frozen
   (ADR-0262), so this follows the change rules (ADR-0165). No wire, registry or schema changes here.

Build order (operator, 2026-12-28): after larger groups and the storage pool.

## Design sources read

Read: the two amended documents, ADR-0092, ADR-0093, ADR-0095, ADR-0096, ADR-0124, ADR-0129, ADR-0132, ADR-0287; the
constitution digest; the parts on plugins' taint, services, bots and notices of
[`PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md`](../docs/architecture/ecosystem/PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md),
[`ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md`](../docs/architecture/client/ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md),
[`THEMES_FONTS_AND_PERSONALIZATION.md`](../docs/architecture/ux/THEMES_FONTS_AND_PERSONALIZATION.md),
[`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md),
[`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md),
[`INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md`](../docs/architecture/ecosystem/INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md)
and [`spec/cddl/service.cddl`](../spec/cddl/service.cddl). Not read: the rest of those, ADR-0082, ADR-0083, ADR-0122, the messenger baseline queue,
and the client, transport and import/export documents.
