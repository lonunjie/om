# ADR-0463 — A bot whose adder left waits until an admin approves it again (operator decision)

- **Status:** Accepted. The rule is the operator's (2026-12-31); how it is built is the agent's, under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379). Independent review belongs to the stability phase (ADR-0347).
- **Date:** 2026-12-31
- **Class:** Core behaviour and screens. No new object, field, operation or label on the wire: approving sends the
  installation record of ADR-0303 that adding a bot already sends.
- **Amends:** [ADR-0445](ADR-0445-a-bot-program-and-its-side-of-a-group.md) rule 6,
  [ADR-0446](ADR-0446-a-bot-link-and-adding-a-bot-from-a-group.md) rules 5 and 8,
  [ADR-0447](ADR-0447-a-withdrawn-bot-endpoint-and-newcomers-to-a-group-with-a-bot.md) rules 6 and 7 and its first limit.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`,
  `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; the digests of the others.

## Context

A bot is let in by one person, who answers for it in the group. When that person left, members who had seen them add the
bot went on writing to it and hearing it. Somebody who joined later could not check the record they had signed, so did
not hear it. People in one group saw different conversations, and nobody present answered for a program that read
everything.

The operator decided: when whoever added a bot leaves or is removed, nobody's messages reach it until a group admin
approves it again. After that everyone is heard again. Members can see that it is paused.

## Decision

1. **What an installation stands on.** It stands while it is live, makes the bot a full member, and its signer has been
   a member ever since they signed it. Each device notes the signer's membership when it accepts the record, and the
   bot's. Somebody who left and came back holds a new membership, so their return does not wake the bot. Removing the
   bot ends every approval of it: added again, it stands on the new one alone.
2. **Paused** is a bot in the group with no standing installation. Every device works this out from the same group state
   and records.
3. **While it is paused,** no member's app encrypts a message to its endpoints. This holds in Core, where recipients are
   chosen and again where a frame is sealed (`bot_paused`). A message still waiting for it in the outbox is deleted when
   the pause begins. What the bot itself writes is dropped too. It is still sent the group's Commits, so it can go on
   without joining again.
4. **Approving it again** is a new installation, signed by a member holding `room.install_service`. It names the same
   head and the same card as before. Any of the approver's devices can sign it: the control head does not change, so the
   main device is not needed.
5. **The approver answers for it from then on.** If they leave, it is paused again, unless another standing
   installation remains.
6. **Nothing from the pause arrives later.** No app keeps such a message for the bot, and approving sends none.
7. **Newcomers** are given only standing installations. So they agree with everybody else, whether they join before,
   during or after a pause (one exception is under Limits). They check the signature as before, and that the signer is a
   member. That the signer was an admin when they signed, they take from whoever let them in, as they take the group's
   state: the signer may have lost the role since. This relaxes ADR-0447 rule 7 in that one point. For the same reason
   an approval already on its way counts when its sender loses the role before it arrives.
8. **On screen.** Every member sees on the group's page that a bot is paused; the bot list and Settings say why. Only
   somebody who may approve it sees "Approve". It asks first, and says that whoever runs the bot can read everything
   from now on, that it never gets what was said meanwhile, and that it pauses again if they leave.

**Alternatives not taken:** passing newcomers the departed member's record with proof of their device (the bot would go
on reading with nobody answering for it); removing the bot when its adder leaves (it would need a new link to return);
handing it to another admin by itself (nobody asked them); a new "approve" message (the installation says the same).

## Limits

- The bot keeps its place in the group's encryption. No app sends it a message while it is paused, but somebody who
  passed it one could let it read that one, as they could repeat the words to it. Removing the bot ends that.
- The pause starts on each device when it accepts the change that takes the person out. Messages sent before that reach
  the bot.
- An added bot is paused for the moment between joining and its installation arriving.
- After very many messages by one person within one epoch, a bot that missed them may not be able to read that person
  again until the next change in the group.
- Losing the admin role does not pause a bot; leaving does.
- **A newcomer cannot check an installation whose signer has since taken the device that signed it out of the group.**
  For them alone the bot is paused: it does not get their messages and they do not see its posts. If the newcomer is an
  admin, they can approve it, which settles it for everyone; otherwise an admin removes the bot and adds it again.
- The approver does not control the bot's head, so cannot withdraw its key (ADR-0447). Any admin can remove the bot.
- **Older builds.** Released versions (0.4.2 and earlier) have no bots and cannot take part in a group with one. A test
  build of 0.5.0 from before this record does not pause: it goes on sending its user's messages to the bot after the
  adder left. It takes the approval as an ordinary installation. A record such a build stored has no membership noted,
  so after the update that bot is paused until an admin approves it.
- Bridges are not changed (ADR-0345).

## What others can learn

Members learn who approved the bot, as they learn who added it. The bot can tell from the silence and the Commits that
it is paused. Beacons see only that fewer frames go to its mailbox.

## Where did authority go?

From someone who is no longer there to a present admin. `room.install_service` already decided who may let a bot in; no
new permission is added, and the bot gains none.

## Evidence

`crates/om-core/tests/groups_bot_paused.rs`: leaving and removal, the refusal to a non-admin, approval, the adder's
return, newcomers during and after a pause and after the adder lost the role, an approval that crosses
its sender's loss of the role, a bot removed and added again, a message still in the outbox, a kept frame, and an approver who leaves.
