# om-bot

The program a bot runs as (ADR-0443): a full member of the groups it was added to, with its own keys. **Engineering
builds only for now**: no release can add a bot yet, so this is not something to use.

```
pnpm --filter @om/core-wasm build:wasm:scope
pnpm --filter @om/bot build
node apps/bot/dist/om-bot.mjs init https://your-beacon.example    # OM_BOT_ADMISSION, if the Beacon asks for it
node apps/bot/dist/om-bot.mjs card "Weather bot"                  # the link that adds it, once per group
node apps/bot/dist/om-bot.mjs run
```

`card` prints an `om:bot/` link (ADR-0444). Paste it in the group, under Services and bridges. It adds the bot to one
group, works for seven days, and whoever has it can add the bot, so give it only to the person who should.

`run` writes one JSON line for each thing it hears (`joined`, `message`, `removed`) and takes
`{"conversationId":"...","text":"..."}` lines on its input. It runs no command and follows no link.

It keeps its keys in `~/.om-bot` (`OM_BOT_DIR`), readable by you alone. Whoever copies that folder is the bot.
It reads everything said in its groups, stores no messages, never answers another bot and writes at most 20 messages a
minute to a group. Members take at most 30.
