# ADR-0361 — An invite can add its first user by itself; Undo shows its time and is not lost; block before the other side connects

- **Status:** Accepted by operator direction (Majal, 2026-12-22: "yes, make all four changes and push them to main"; "i think we should allow blocking even if they are not online"; "remember our animations here are functional"). Nothing here is released.
- **Amends:** [`INVITES_INTROGATE_AND_SPAM.md`](../docs/architecture/discovery/INVITES_INTROGATE_AND_SPAM.md) section 10, "A sender MUST NOT be silently promoted from MessageRequest privileges to normal relationship privileges": an inviter may choose this promotion in advance for one invite, and is told when it happens. Changes points 4 of [`ADR-0360`](ADR-0360-message-requests-by-how-they-reached-you-undo-and-fewer-cards.md).
- **Date:** 2026-12-22
- **Decided by:** operator (the four changes, automatic accept on by default); the agent (24 hours, the drawing of the countdown, how it was put to the operator).
- **Builds on:** ADR-0181, ADR-0319, ADR-0354, ADR-0360.
- **Design sources read:** as ADR-0360, with the constitution through [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

The person who invited someone still had to accept them: a second yes for a choice already made. It is there because a link can be forwarded or read by someone else, it serves whoever opens it first, and the name on a request is self-typed.

## Decision

1. **"Add them automatically"** is a switch on each invite, **on** for each new one. While on, the first request on that invite is accepted without asking, for **24 hours** from the invite's making. After that, or when off, or when the host has no spare mailbox at that moment, the request waits as before. A published address never does this. It is a local choice (`SetInviteAutoAccept`); nothing on the wire changes.
2. **The person is told.** The chat reads "Joined with your invite", and until the inviter writes, it says who joined, that they chose that name, and offers Block there.
3. **Undo shows its time** on the button itself (operator, 2026-12-22: "use the two grays", "moving the whole button to a disabled button state", "a bit smaller and more muted than the others"). It is a smaller, muted gray button, tinted from the theme's text colour so it works in light and dark. The disabled look sweeps in from the start of the line (left to right in left-to-right languages), so the button is fully disabled-looking when the choice is sent, then fades out. No accept or block colour: the line beside it says which. The touch target stays full size. With motion reduced it stays still and shows the seconds left.
4. **A choice is not lost by leaving.** Hiding or closing OM sends it at once. If that does not finish, it is kept on the device (request id, choice, due time) and sent at the next open.
5. **Block is offered for any contact that is not restored history**, including before the two sides have finished connecting. Core already allowed it, and sends nothing further to someone blocked.

## The risk accepted

With the switch on, whoever opens the link first within a day becomes a contact: they can message and call, and receive what a contact receives, the profile photo included. Blocking cannot take back what was already received. The switch and its hint are where this is chosen.

The project's rule is "off by default for anything that reveals something to others". This default rests on reading the inviter's own act of making and sending an invite as that consent. The operator chose it with the risk stated.

## Consequences

- An invite works with one tap on the other side, as long as the inviter's OM is open to receive it.
- Leaving OM during the 10 seconds now commits the choice; Undo is only there while OM is on screen.
