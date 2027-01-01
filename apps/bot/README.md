# om-bot

The program a bot runs as (ADR-0445): a full member of the groups it was added to, with its own keys. It needs Node 24,
and a Beacon it may use.

**A folder to run it from:** `node apps/bot/pack.mjs` builds `apps/bot/dist-pack/om-bot-<version>/`, which runs on its own
(see [`RUN.md`](RUN.md), packed as its README). The `bot` workflow builds the same folder and keeps it as a download; it is
not signed and not a release. From the repository:

```
pnpm --filter @om/core-wasm build:wasm:groups
pnpm --filter @om/bot build
node apps/bot/dist/om-bot.mjs init https://your-beacon.example    # OM_BOT_ADMISSION, if the Beacon asks for it
node apps/bot/dist/om-bot.mjs card "Weather bot"                  # the link that adds it, once per chat or group
node apps/bot/dist/om-bot.mjs run
```

`card` prints an `om:bot/` link (ADR-0446). The group's creator opens the group's details and presses **Add a bot**; one person alone chooses **New chat**, then
**Chat with a bot** (ADR-0468). It adds the bot to one
chat or group, works for seven days, and whoever has it can add the bot, so give it only to the person who should.

`run` writes one JSON line for each thing it hears (`joined`, `message`, `removed`) and takes
`{"conversationId":"...","text":"..."}` lines on its input. It runs no command and follows no link.

It keeps its keys in `~/.om-bot` (`OM_BOT_DIR`), readable by you alone. Whoever copies that folder is the bot.
It reads everything said in its groups, stores no messages, never answers another bot and writes at most 20 messages a
minute to a group. Members take at most 30.
