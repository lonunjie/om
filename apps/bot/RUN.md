# Running an OM bot

A bot is a program that takes part in OM chats. **Whoever runs it can read everything said in its chats**, so tell people
that before you give them its link.

You need [Node](https://nodejs.org) 24 or newer and a Beacon the bot may use. Nothing else is installed.

This folder is not a signed release. To check that the files arrived as they were built: `sha256sum -c SHA256SUMS`.

## Start

```
node om-bot.mjs init https://your-beacon.example    # once; set OM_BOT_ADMISSION if the Beacon asks for it
node om-bot.mjs card "Weather bot"                  # prints the link that adds the bot
node om-bot.mjs run                                 # keep this running
```

A link starts with `om:bot/`. It adds the bot to **one** chat or group, works for seven days, and anyone who has it can use
it, so give it only to the person who should. Make a new link for each one.

- For a chat with one person: they choose **New chat**, then **Chat with a bot**, and paste the link.
- For a group: whoever made the group opens its details and presses **Add a bot**.

## Talking to it

`run` writes one JSON line for each thing it hears (`joined`, `message`, `removed`). To answer, write a line like this to
its input:

```
{"conversationId":"...","text":"Hello"}
```

Connect your own program to those two streams. The bot itself runs no command and follows no link. It writes words only, at
most 20 messages a minute in a chat, and never hears another bot.

## Its keys

The bot keeps its keys in `~/.om-bot` (set `OM_BOT_DIR` to use another folder), readable by you alone. Whoever copies that
folder is the bot. Back it up if you want to keep the bot; delete it to end the bot. It stores no messages.
