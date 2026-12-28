# ADR-0427 — Building the agent connection (ADR-0421)

- **Status:** Accepted for engineering (delegated; additive). Built in slices. No release and no security claim.
- **Date:** 2026-12-29
- **Decided by:** operator, 2026-12-28 (ADR-0421). The choices below are delegated (operator 2026-12-14: "You decide
  each time. If you're confident, no need to ask me.").
- **Builds on:** ADR-0421.
- **Scope:** `bots_agents_interop`, `reference_client_ui`.

## Slice 1: the program and its link to the app

1. **`apps/agent` (`om-agent`)**, plain Node with no dependencies. It speaks MCP over stdio and has a local API on
   loopback. It stores two keys in `~/.om-agent/config.json` and no messages.
2. **The link is HTTP long polling on `127.0.0.1:8737`.** The app asks for work and posts answers. A fixed port keeps
   the app's content security policy to one added address.
3. **Both sides prove the connect code** (32 random bytes the person copies from the program into OM) before any chat
   text moves, and every request the program hands the app carries a MAC. Another program that takes the port can ask
   for nothing. The program answers only the OM origin and its own host name, so another web page or a rebound DNS
   name gets nothing. Scripts use a second key and are refused if they come from a web page.
4. **Tools:** list chats, read a chat, put a draft in the message box, send a message after the person approves the
   exact text. There is no tool for devices, recovery, settings or anything else.
5. A program running as the same user on the same computer can read the keys file. The link does not protect against
   that, and nothing in the app can.

## Slice 2: what Core holds and says

6. **One connection per device.** The device that runs the program holds it: a name, an end date (at most 366 days) and
   the chats it gets, each as **read**, **draft** (read and write into the message box) or **ask** (also ask to send).
   A new connection gets no chat. Only a main (control) device may connect or give more; the connection ends when that
   device stops being one, and on its date.
7. **The person's other devices** get the whole record over their own sessions (kind 14, its own codec), show a notice
   while it is connected, list its chats, and can remove it.
8. **Contacts are told** inside the 1:1 session: `{0: 26, 1: 1, 2: seq, 3: access}`, where 0 means no longer. Their chat
   info shows the line on the reserved surface. A chat is not handed to the program before this has been sent. Older
   builds ignore kind 26 and show nothing.
9. None of this enters a backup or a history export. A restore never gives an agent access again.

## Slice 3: the app

10. **Settings > Devices > Agent access**: connect with the code, choose each chat, see what it did (the last 100
    entries, sealed on this device), disconnect. It and Help carry the plain warning of ADR-0421 section 5.
11. **A send is approved by the person**, who sees the exact text on whatever screen they are on. It is then sent as the
    person, unmarked, as ADR-0421 section 2 says for what the person checked.
12. A draft never replaces words already in the box. View-once and disappearing messages are never handed to the program.
13. It works while OM is open and unlocked in a browser on that computer. The page's content policy gains one address,
    `http://127.0.0.1:8737`.

## Not built yet (departures from ADR-0421)

- **Sending without approval**, and with it the agent's own ServiceID and key, the signed RepresentationGrant, the mark
  on its messages and the switch that turns the mark off. Until then the agent has no identity of its own: it acts only
  through the person's client, within the chats and levels above, and nothing it sends leaves without their yes. The
  main-device rule is a check in Core, not a signed grant.
- **Groups.** Only one-to-one chats can be given.
- **The other devices learn of a connection from the device's own record** (slice 2 point 7), not from
  AccountControlState as ADR-0129 rule 6 asks of the signed grant. The record is authenticated and the notice has no
  dismiss control.
- **Connected services** as its own list does not exist; the Agent access screen is where agent connections are
  listed and removed.
- When sending without approval is built, the default is that a group needs **no admin approval** for it, kept easy to
  change. The operator has not said; they may veto it.

## Limits

- The end date follows the device's clock.
- Recent Chrome asks the person once before a public website may reach a program on their computer. The tests run the
  app on this computer, where no question is asked, so this has not been tried on the public address.
- Connecting two profiles in one browser to the same program lets that program see whichever profile is open. Connect
  only the profiles it may see.
- Tested in Chromium. Safari may block a page from reaching the program; Firefox is not tested.

## Design sources read

Read: ADR-0421, ADR-0129; the whole of client endpoint distribution, one-to-one cryptography, identity and recovery,
metadata privacy and interface design; summaries for first contact, delivery and time and ordering. Not read: the other
domains, and the ecosystem documents beyond what ADR-0421 lists.
