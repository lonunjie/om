# OM web 0.5.0 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

These notes are written ahead of the release. Nothing has been signed or published as 0.5.0 yet. It goes with delivery
service (relay) release 0.7.0.

## Before you update

- **No rollback.** You cannot go back to an older version after this update.
- **Everyone in a group needs the update** for topics, topic moderators, reply threads, group photos, earlier messages for
  new members, chat access for agents and bots. A bot can be added only to a group made after the update.
- **Each person's own Beacon needs the update** for second-device posting, channel alerts, followers, channel photo removal
  and the new recovery clock.
- **Older versions** (0.4.2 and earlier) show hidden words openly, show no "Forwarded" label and ignore the request not to
  be named. They show no community or discussion group, only the owner's channel posts, and only the words of a photo post.
- **Bots:** 0.4.2 and earlier have none and cannot take part in a group with one. Early test builds of 0.5.0 go on sending
  messages to a bot after the person who added it left, until they are updated.
- **A block** carries to your other devices only when both have the update.

## What changed since 0.4.2

### Groups and communities

- Communities keep related groups together. The maker is the admin, can rename it and remove members, and can take a
  removed person out of the maker's own groups too.
- Reply threads: follow, mute or list them, send stickers and schedule messages inside one.
- Topics can be followed or muted and have their own moderators. Groups can have a photo.
- A group may show earlier messages to new members. It is off until an admin turns it on.
- Larger groups can send through a Beacon.
- Anyone holding a new group link can take a guest place on the sharer's Beacon (10 at a time, 5 a day). A place counts
  for a day, and for the full 30 days once the person is let in. Turning them down frees it at once.

### Channels

- Several people can post, each from their own Beacon, also from a second device.
- Photos in posts, and a linked discussion group.
- Alerts while OM is closed, a follower count, and follower names only by choice. Alerts for channels you follow are off
  until you turn them on. Guests in a browser get no channel alerts.
- Guests in a browser can turn on alerts for messages, once the inviter's Beacon has the update.
- The Android app has one new permission, to stay awake while it looks for channel posts. Its follower alerts show the
  channel's service the phone's network address about every half hour.

### Messages and chats

- Underline, hidden words, code and quotes, and lists. Files in scheduled messages.
- A forward names who first wrote it, unless you or they turn that off.
- "Introduced by" on a shared contact, and a report with the messages you pick.
- Large files are sent in pieces. Files can be kept on your Beacon or in your Google Drive.
- Drafts, mute, archive, pins, stars, folders and the look follow you to your other devices.
- A file someone sent you can be fetched again through your other device.

### Screens

- Spanish and Chinese, machine-translated.
- Calls, People and Files tabs are shown by default.
- Tap or hold a message to lift it, with mouse and keyboard ways to the same actions.
- **Swiping a chat left now archives it** on that device.
- On an iPhone or iPad, OM is set up only in the app on your Home Screen.

### Agents and bots

- You can let your own AI agent read and write in chats you choose. Others see in the chat that you have one.
- A group's creator can add a bot that somebody runs.
- When the person who added a bot leaves the group, the bot is paused: nobody's messages reach it until an admin approves
  it again. It never gets what was said meanwhile.

### Recovery

- An account keeps its 72-hour wait until it makes a new safety code. New codes under Hardened, Maximum Privacy or Custom
  wait 7 days.
- Update every device before making a new code under Maximum Privacy, or after more than 8 account changes.
- The recovery kit needs a new safety code on existing accounts.
