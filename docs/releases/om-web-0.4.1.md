# OM web 0.4.1 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

These notes are written ahead of the release. Nothing has been signed or published as 0.4.1 yet. It goes with delivery service (relay) release 0.6.0. It also works with 0.5.0, but a Beacon on 0.5.0 cannot serve a second device until its owner updates it (Settings, Your Beacon).

## What changed since 0.4.0

### Setting up your own

- The setup button now says **Continue to Cloudflare**, with Google or Apple named under it. The heading is **Let's set up your Beacon**, and **What is a Beacon?** under it opens a short explanation with a link to [`HOW_OM_WORKS.md`](../HOW_OM_WORKS.md).
- Someone who came by an invitation or a group link and reaches setup sees these same words, and is still told who invited them. A guest still chats first.
- Someone who came by a group link is told there that they can ask to join once set up.
- **You already use OM:** when the sign-in finds an OM Beacon already in the Cloudflare account, nothing is made by itself. The person can add this device to the OM they use (the code and six digits), recover it on the same Beacon if the other device is lost, start over on it after an explicit confirmation, or say someone else uses that Cloudflare account.
- **I already use OM**, on the first setup page: scan or type the code from your other device, compare the six digits, and the new device uses your Beacon. No sign-in, and nothing to set up. The device you set your Beacon up on is the one that has to approve. Update OM on that device first: an older app adds the new device without letting it into the Beacon.
- **An invited person who already uses OM** is asked before a new account is made, and can still switch to their existing OM afterwards.
- **A backup Beacon** is refused in the same Cloudflare account as the main one, because both would fail together.

### Chats

- **Pin** a chat or group to keep it first, or **mark it as unread** ([ADR-0384](../../decisions/ADR-0384-pin-a-chat-and-mark-it-unread-on-this-device.md)). Right click or press and hold its row, or open its details or the group's page.
- **Starred messages:** star a message and find it again in one list ([ADR-0385](../../decisions/ADR-0385-starred-messages-on-this-device.md)).
- **Folders** for chats, groups and channels ([ADR-0386](../../decisions/ADR-0386-folders-for-chats-on-this-device.md)). A chat can be in several, and deleting a folder deletes no chat.
- **Notes to self:** write things down for yourself, below the chat list ([ADR-0397](../../decisions/ADR-0397-notes-to-self-on-this-device.md)). Text only. They are kept on this device, not synced and not backed up.
- Pins, unread marks, stars and folders are kept on this device only. They are not sent to anyone, not in a backup, and do not appear on your other devices.

### Group calls

- **Group calls can now be started and joined.** In a new group, and in an older one, whoever may send messages may start a call ([ADR-0382](../../decisions/ADR-0382-who-may-start-a-group-call.md)). An older app has group calls off or does not show the call until it is updated.
- **Call tiles:** each device in the call has its own tile, with the person's name and how its connection is doing.
- **One person shows as one person**: your other device (or someone else's) is marked as such under the same name, the call counts people, and a second device of yours joins with its microphone off.
- **Finding a running call:** Someone who joins the group, a newly linked device and an app that was reloaded also see a call that is already running, with these limits:
  - Somebody in the call must have this version too, or a newcomer does not see it. It usually shows at once, sometimes only after up to 10 minutes.
  - An app that is reloaded during a call leaves the call; join it again. If the app is not opened again, the others may go on seeing that device in the call.
  - If two people start a call at the same moment, there are two calls. The group shows one of them.
- **Not every call connects yet.** Help for calls, for networks that block direct calls and for calls with more than 4 devices, is built into setup but switched off ([ADR-0381](../../decisions/ADR-0381-setup-turns-on-help-for-calls.md)). Unless an owner has set it up on their Beacon by hand, devices connect only when they can reach each other directly, and a call with more than 4 devices may not connect them all.

### Messages

- **✓✓ means the other person's device has your message** ([ADR-0387](../../decisions/ADR-0387-receipts-that-never-ring.md)). It never makes a notification. If your Beacon is older than relay 0.6.0, or their app is older than this version, it can come later or not at all.
- **Online and last seen**, if you want it: Settings, Privacy, More ([ADR-0403](../../decisions/ADR-0403-online-and-last-seen.md)). Off by default and mutual, one-to-one chats only. Your Beacon, which already sees when you connect, keeps the last time, rounded to five minutes. It needs a Beacon on relay 0.6.0. It has not been tried on a real phone.
- **Read receipts**, if you want them: Settings, Privacy, More ([ADR-0388](../../decisions/ADR-0388-read-receipts-off-and-mutual.md)). Off by default. You see others' only while you send yours. One-to-one chats only. Like ✓✓, "Read" needs the updated Beacon to arrive without waiting for a reply: with an older one it goes along with the next message.
- At Hardened and Maximum Privacy no receipts are sent.
- **Info** on a message you sent in a one-to-one chat shows when it was sent and when this device got its delivery and read receipts ([ADR-0395](../../decisions/ADR-0395-message-info.md)). A receipt time is when it arrived, which can be later than it happened. Messages whose receipts came before this version show "Time not recorded".

- **A mention mark:** a group where someone mentioned you shows "@" in the chat list, even when muted ([ADR-0393](../../decisions/ADR-0393-mention-mark-in-the-chat-list.md)). A muted group still sends no notification.
- **`@everyone`** calls on every member of a group ([ADR-0396](../../decisions/ADR-0396-everyone-in-a-group.md)): anyone in a group of up to 32 members, admins and owners above that. It marks the chat the same way.
- **A sound for new messages** ([ADR-0398](../../decisions/ADR-0398-a-sound-for-new-messages.md)): a short chime, silent for muted chats and the chat on screen. It follows the notifications switch until you choose in Settings, Notifications.
- **GIFs** ([ADR-0399](../../decisions/ADR-0399-sending-gifs.md)) play in the chat when you press Play, and can be pasted into a chat's or group's message box. There is no GIF search.
- **View once** ([ADR-0400](../../decisions/ADR-0400-view-once.md)): a photo, video or voice recording that the other person can open a single time, in one-to-one chats and groups ([ADR-0404](../../decisions/ADR-0404-view-once-in-groups.md)). A screenshot can still keep it, and an older app does not show it.
- **Sharing a contact** ([ADR-0401](../../decisions/ADR-0401-sharing-a-contact.md)): when a person lets their contacts share their card (off by default, Settings, Privacy), a contact can pass it on in a one-to-one chat, and the receiver can ask to connect. Turning it off stops every card already shared. It has not been tried on a real phone.
- **Video messages** ([ADR-0402](../../decisions/ADR-0402-video-messages.md)): record up to a minute in a chat or group, watch it and send it; it plays when pressed. It has not been tried on a real phone, and one browser's recording may not play in another.
- **Chat wallpaper:** a few plain colours and patterns in Settings, Appearance, More ([ADR-0394](../../decisions/ADR-0394-chat-wallpaper.md)). It stays in this browser.

### If someone floods your Beacon

- **A new Beacon's address cannot be guessed** from your account's name ([ADR-0390](../../decisions/ADR-0390-beacon-names-that-cannot-be-guessed.md)). Existing Beacons keep theirs.
- **OM says when your Beacon is unusually busy** and offers to move to a different one. Nothing moves by itself ([ADR-0391](../../decisions/ADR-0391-unusually-busy-beacon-and-the-move.md)).
- **Block, then move:** someone you blocked is not sent your new address. Block them on each of your devices before adding the new Beacon; people in a shared group still learn that group's address.

### Status, location and photos

- **Status:** a short text to the people you pick, gone after a day, with no views or reactions ([ADR-0405](../../decisions/ADR-0405-status-and-live-location.md)).
- **Live location:** share where you are with one person for 15 minutes, 1 hour or 8 hours. It moves only while OM is on screen, and needs a Beacon on relay 0.6.0. **Open in maps** hands a shared place to the phone's maps app, only when tapped. Not tried on a real phone.
- **Smaller photos** by default, which also removes where a camera photo was taken; "Send in full quality" sends the file as it is. A small PNG, WebP or AVIF is sent unchanged ([ADR-0406](../../decisions/ADR-0406-pictures-heic-and-smaller-photos.md)).
- **HEIC** photos open where the phone can decode them. Not tried on a real phone.
- **Look and setup:** tidier Settings, your photo at the top, a "Search" box at the bottom, and a Home Screen step on Android.

### Your devices

- **Already set up in Safari?** On an iPhone or iPad, the Home Screen app now asks this on first run, because the two keep separate data. It leads to adding the Home Screen app as a device: copy the link in Safari and approve there ([ADR-0389](../../decisions/ADR-0389-already-set-up-in-safari.md)).
- **New chats** started after linking now appear on your other devices too. Two devices linked earlier that share no chat have to be linked again (remove one, then add it).
- **Groups** follow to your other devices once every device in the group has confirmed that its app supports it; until then the group page says who it is waiting for. A group that asks for an administrator's approval still waits for it.
- **Removing a device** also ends its use of your Beacon, once the device you set the Beacon up on is online.
- After updating, a profile cannot be opened by an older version of OM.

### Deleting a profile

- Deleting a profile now removes its channels and mailboxes and ends your other devices' access to the Beacon. When nothing else uses the Beacon, OM offers to remove it too. When something cannot be removed, the page says what is left.
- Channels made on another device have to be deleted on that device.

### Fixes to setup

- **Reloading on the way to your own setup:** an invited person who chose it is no longer shown the Join screen again after a reload.
- **Setting up your own from an invitation:** someone who chose this instead of joining now finishes it after the Cloudflare sign-in, instead of landing back on the Join screen.

### Group changes are no longer lost

- A change made right after seeing someone else's change no longer loses to it, and one member's clock can no longer stop other people's edits, reaction removals or vote changes from taking effect.

### Typed words are kept

- **Changing your delivery service** restarts the app in place. Words typed just before are still in the message box afterwards.
- **A send that finishes after you switched chats and came back** no longer empties newer words from the box.
- **When an open chat turns out to be a group**, you can go on typing in the group's message box.
- **Channels:** words typed while a post or an edit is being sent stay in the box, and an edit stays open.
- **Locking:** words typed while OM is saving your drafts to lock are saved too, unless saving keeps failing.
