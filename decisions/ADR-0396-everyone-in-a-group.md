# ADR-0396 — `@everyone` in a group (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim.
- **Date:** 2026-12-26
- **Decided by:** the coordinating agent under the operator's delegation; the operator asked for the everyday features other messengers have.
- **Builds on:** ADR-0222 (mentions), ADR-0393 (mention mark). It replaces only the last sentence of ADR-0393 rule 2 ("there is no mention of everyone"). Amends no audited text.
- **Scope:** `reference_client_ui`.

## Decision

1. In a group, `@everyone` (its own word, any capitals) means every member. It travels as **ordinary text**. No mention node, account set, capability or wire object is added, so an older app shows the words and nothing else.
2. Each receiving app decides for itself whether it counts: it does when the sender is a member of a group of 32 members or fewer, or is an admin or owner of a larger one. When it counts, the words are shown as a mention and the chat list shows the "@" mark, muted or not (ADR-0393). Otherwise it is plain text.
3. The `@` list offers "everyone", after the people, to whoever may use it, in a group with at least three members. One-to-one chats have no `@everyone`.
4. An edit that adds or keeps `@everyone` follows the same rule, because it reads the words. A real mention of a member whose name is "everyone" stays a mention of that member.
5. Nothing rings because of it (ADR-0393 rule 3).

## Where did authority go?

Nowhere. It grants nothing and reaches nobody outside the group. The limit on who may use it is applied by each receiver to what it already knows about the group, so a changed app cannot make another device count it.
