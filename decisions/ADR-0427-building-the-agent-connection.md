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

## Slice 4: sending on its own

14. **A fourth level per chat, "send on its own".** Off for every chat until the person chooses it. No question is
    asked for those sends; at most 60 an hour, so two agents cannot answer each other without end. Text only.
15. **The message is the agent's** (ADR-0421 section 2): the frozen `ServiceRepresentedConversationEvent` of ADR-0262,
    with the service as author and, in key 13, the account and the hash of the grant. No wire, registry or schema is
    added to the event. An older build refuses such a message, so both people need this one.
16. **The grant.** The connection has a ServiceID. The control device that connects it signs a RepresentationGrant for
    `message.send` that ends when the connection ends. The contact gets it, and the mark setting, in the notice of
    slice 2 point 8, which is now `{0: 26, 1: 2, 2: seq, 3: access, 4: marked, 5: grant, 6: endpoint}`.
17. **Carried in the person's own device's session**, which answers open item 1 of ADR-0421: the agent is not a third
    cryptographic position, so it has no session or MLS leaf.
18. **The mark** ("AI agent") is on each such message, on by default. A switch turns it off for contacts. The person
    always sees it on their own screen, and the chat info line stays.
19. The person may delete such a message for everyone, and may not edit it into words of their own.

## Slice 5: groups

20. **A group is chosen like any chat,** with the same four levels. The agent reads what this device holds of it.
    **No admin approval is asked** (ADR-0421 open item 1; the operator has not said, and may veto it). The person's own
    rights apply to what the agent sends: posting, slow mode and no links.
21. **Everyone sees the line.** The notice of point 16 also goes inside the group's encryption to every member's
    device, and is said again when the group's devices change, so a new member hears it. The group's info page lists
    who has an agent there.
22. **A message the agent sends alone** is the same service-authored event as in a one-to-one chat, carried in the
    person's device's place in the group. Its grant names that Room (ADR-0262 scope kind 2), so the other contacts of
    the person learn nothing about which groups the agent has.
23. An older build ignores the notice and does not show the agent's message.

## Slice 6: every chat at once

The operator, 2026-12-28: "For the adventurous, there should be a warning button/setting with confirmation to enable
it for the whole account. Where the bot/agent can control all the chats, one on one or groups, whatever the user has
access to." This amends ADR-0421 section 1, "Access is chosen per chat".

24. **Off for every connection.** It is turned on only on the Agent access screen, after a warning that says the agent
    reads every chat and sends without asking, that anyone who messages the person could try to trick it into sharing
    other chats, and that everyone they chat with sees they use an agent.
25. **It covers** every one-to-one chat and group, later ones too, at "send on its own", with the hourly limit of
    point 14. Requests not yet accepted and blocked contacts are not chats and are not covered. The choices made chat
    by chat are kept and apply again when it is turned off.
26. Devices, recovery and security settings stay out of reach. The chat info line and the mark behave as above.

## Departures

- **The agent signs nothing.** ADR-0421's table has its messages signed with its own key; here the program holds no
  signing key and cannot send except by asking the person's OM, which writes the event as the agent's. The endpoint id
  in key 6 names no key, and there is no ServiceControlState, ServiceDefinition or installation record. So "the
  session authenticates the endpoint" (EVENT_MODEL) means the person's device here. The clock's tiebreak equals the
  id in key 6, which nothing else authenticates (ADR-0121 rule 2).
- **A message whose grant cannot be checked is kept with the mark, not refused** (ADR-0262 has the receiver refuse it).
  It is never shown as the person's own words, and the mark is hidden only when the grant matches. The receiver checks
  that an active control device of the contact's account signed the grant for that account, not the exact account
  state the grant names.
- **No signed revocation.** Removing access drops the grant and tells contacts.
- **In a group the receiver checks** that the grant was signed by the very device that sent it, which the group
  authenticates as that member's. It does not check that device's control role against the member's account state.
  Agents are not Room members or Room services: there is no installation, no `service_policy` check and no
  `room.install_service`.
- **The other devices learn of a connection from the device's own record** (slice 2 point 7), not from
  AccountControlState as ADR-0129 rule 6 asks of the signed grant. The record is authenticated and the notice has no
  dismiss control.
- **Connected services** as its own list does not exist; the Agent access screen is where agent connections are
  listed and removed.

## Limits

- The end date follows the device's clock.
- A copy of a chat restored from a backup, or passed to a newly linked device or a new group member, shows no mark.
- Recent Chrome asks the person once before a public website may reach a program on their computer. The tests run the
  app on this computer, where no question is asked, so this has not been tried on the public address.
- Connecting two profiles in one browser to the same program lets that program see whichever profile is open. Connect
  only the profiles it may see.
- Tested in Chromium. Safari may block a page from reaching the program; Firefox is not tested.

## Design sources read

Read: ADR-0421, ADR-0129, ADR-0262; the whole of client endpoint distribution, one-to-one cryptography, identity and
recovery, metadata privacy, time and ordering, groups, and interface design; summaries for first contact and delivery. Not read:
the other domains, and the ecosystem documents beyond the service and agent ones those decisions list.
