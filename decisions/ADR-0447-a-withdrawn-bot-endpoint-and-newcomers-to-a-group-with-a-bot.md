# ADR-0447 — A bot's withdrawn endpoint, and newcomers to a group with a bot (ADR-0309 slices 2 and 5)

- **Status:** Accepted by operator delegation (Majal, 2026-12-29: "Bots can be started."). The choices below are by the
  agent; the operator may change them. Independent review belongs to the stability phase (ADR-0347).
- **Date:** 2026-12-29
- **Amended by:** [ADR-0463](ADR-0463-a-bot-whose-adder-left-waits-for-an-admin.md) (rule 6 and the first limit: a bot whose adder left is paused for everybody; rule 7: a
  newcomer takes from the inviter that an installation's signer was an admin when they signed).
- **Class:** Core behaviour, screens and one added wire field, engineering only (`scope-engines`, ADR-0268). No new
  object type, operation or label. The frozen `frame-body-welcome` gains the optional key 5 (`group-bot-evidence`), with
  vectors.
- **Builds on:** ADR-0309 rules 9 and 12, ADR-0128 rule 1, ADR-0129 rule 6, ADR-0445, ADR-0446 and
  [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../docs/architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md)
  ("Endpoint revocation reaches every Room").
- **Design sources read:** as in ADR-0445.

## Context

ADR-0309 left two things out. When a bot's head withdrew an endpoint, members stopped sending until an admin removed the
bot. And a group holding a bot took in nobody new.

## Decision

### A withdrawn endpoint (slice 2)

1. **The intent is `device.remove_revoked`**, the frozen operation for a revoked device, naming the service as the
   principal and the endpoint as the device (`authorization_kind` 4, membership; no capability). Its account-generation
   field holds the service head's version and its head hash field that head's hash. No wire changes.
2. **What withdraws an endpoint:** any accepted head revokes it, or the group's one head no longer lists it as active. A
   member accepts the Commit only when the head it holds says the same.
3. **Who commits, and when.** The coordinator's device at once; any other member's device once the Room's
   `sequencing_timeout` has passed since it saw the withdrawal. Receivers never check the wait.
4. **The head goes first.** The committing device says the head again ahead of its Commit, so no member drops the Commit
   for want of it. That copy does not go to the withdrawn endpoint.
5. **The bot stays on the roster** with no leaf: it reads and posts nothing, the screen says its keys were withdrawn,
   and whoever manages the group can remove it (a Commit that changes the roster only). A new key means a new link.

### Newcomers (slice 5)

6. **The Welcome carries what proves the bot.** `group-bot-evidence`: the signed control heads and installation records
   the group holds for its services, in order, and the route of each of their endpoints. The newcomer also gets the
   account head of every controller, whether or not that person is still in the group.
7. **Checked, not believed.** Each head and record passes the checks one sent into the group passes, and each bot leaf
   must be attested by a key its head lists. A leaf no head proves refuses the Welcome. What the newcomer takes on the
   inviter's word is only that the group bound the service's ID, as it already takes the group's state.
8. **So a group with a bot takes newcomers again:** invitations, links and a member's new device. A bot learns a
   newcomer from the Commit that added them. A group holding a bridge still takes nobody (rule 12 of ADR-0309), and a
   group with a bot still stays off Beacon delivery (ADR-0445).

## Limits

- ~~A newcomer does not hear a bot post if whoever added it has since left: the installation was signed by their device,
  which the newcomer cannot check. Removing and adding the bot again fixes it.~~ Since ADR-0463 such a bot is paused for
  everybody until an admin approves it again.
- Earlier messages passed to a newcomer (ADR-0431) leave out a bot's, which would otherwise read as a person's.
- Services only. A bridge's mapping keeps the interim rule until bridges are built (ADR-0345).
- A head that forked is not acted on: sending stays stopped until its owner publishes one head or an admin removes the
  bot.
- Amended 2026-12-30: whoever controls a bot (the account that added it, on its main device) can withdraw its key from
  the group's bot list. It signs the next head with every endpoint revoked, per group; "Remove" stays the admin's
  control. No new capability and no wire change.

## Where did authority go?

To the service's controllers, who already decide which keys speak for it. A member who commits the removal adds no
authority: the Commit is valid only where the head already says the endpoint is out. A newcomer's inviter passes heads
on and cannot make one: they are signed by the controllers.
