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
