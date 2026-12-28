# om-agent

Lets an AI agent on this computer read and write the OM chats you choose (ADR-0421). No dependencies, Node 24.

1. Get your connect code: `node apps/agent/src/main.mjs code`
2. In OM on the same computer, which must be one of your main devices: **Settings > Devices > Agent access**, paste
   the code, then choose the chats.
3. Point your AI app at the program. For an app that reads an MCP config:

```json
{ "mcpServers": { "om": { "command": "node", "args": ["/path/to/om/apps/agent/src/main.mjs"] } } }
```

OM must be open in the browser while the agent works. The program listens on `127.0.0.1:8737` only, keeps its two
keys in `~/.om-agent/config.json` (readable by you alone), and stores no messages.

For scripts, `node apps/agent/src/main.mjs serve` also answers `POST http://127.0.0.1:8737/api` with
`{"tool":"list_chats","args":{}}` and `Authorization: Bearer <apiKey from the config file>`.

`node apps/agent/src/main.mjs reset` makes new keys, which cuts off every connected app and script.
