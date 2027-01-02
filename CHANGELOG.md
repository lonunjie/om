# 2027-01-02 PHT — Starter stickers, and stickers from your own pictures (not released)

- **The sticker picker is no longer empty.** **Add OM’s starter stickers** brings 20 original ones that travel inside the app.
- **Make a sticker** from a photo, a drawing or any picture file: place it in a square, remove a plain background, name it. It stays on the device until you send it.
- **Send a pack in a chat**, and the other person reviews and installs it. Stickers now show as pictures in the picker; favourites and previews are under **Edit**.
- **GIFs** in the same picker, from Wikimedia Commons, **off until you turn it on** there, after it says what Wikimedia sees. A chosen GIF is sent sealed with its credit ([ADR-0475](decisions/ADR-0475-gif-search-off-until-turned-on-starting-with-wikimedia-commons.md)).
- **Saved GIFs** in the picker. A GIF or sticker you receive has a button to save it, and a Commons GIF offers to turn that search on, after its notice ([ADR-0476](decisions/ADR-0476-saved-gifs-and-keeping-what-arrives.md)).
- **Privacy levels apply to outside GIF services.** Hardened warns more strongly before you turn one on; at Maximum none can be turned on or contacted, and raising to it switches them off. The switch now belongs to each identity.
- Safari and iPhone cannot make stickers yet ([ADR-0474](decisions/ADR-0474-starter-stickers-and-stickers-from-your-own-pictures.md)).
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2027-01-02 PHT — Web app 0.5.1

- **Web app 0.5.1, over 0.5.0**, with the Android app of the same version. Relay stays 0.7.0. Notes: [`docs/releases/om-web-0.5.1.md`](docs/releases/om-web-0.5.1.md).
- It ships everything marked "not released" below since 0.5.0, plus a privacy-policy link under Settings, Help and about, a smaller Android install and the wide-screen fixes from [ADR-UIUX-0030](docs/ux-design/design-decisions/ADR-UIUX-0030-desktop-feedback-one-search-one-composer-pill.md).
- Not independently audited; no security claims.

# 2027-01-02 PHT — See and remove your account's Beacons (not released)

- **Settings > Your Beacon > More shows how many Beacons your Cloudflare account has**, which ones OM uses, and removes the others one at a time, after saying what is destroyed ([ADR-0470](decisions/ADR-0470-the-accounts-beacons-are-counted-and-extras-removed.md)).
- Tried in tests, not against a live Cloudflare account. Nothing was signed or published. Not independently audited; no security claims.

# 2027-01-02 PHT — Calls that ring, a photo in the chat, calmer Beacon screens (not released)

- **An incoming call now rings while OM is open**, and your own call plays a ringing tone while you wait. It does not ring while OM is closed, and may not while it is in the background.
- **A call fills the screen**, with your own picture in a video call, a timer, labelled buttons and **Show chat** to step back to the conversation.
- **A received photo is a tile you tap to see**, then tap again for full screen. Nothing is fetched before the tap.
- **Updating your Beacon shows one "working" screen** from the press until the Beacon answers, and a Beacon that is still waking up is no longer shown as an error; OM checks again by itself.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2027-01-01 PHT — A chat with a bot, and the bot program as a folder (not released)

- **You can chat with a bot one-to-one** from its link: **New chat**, **Chat with a bot**. It is always tagged "Bot", and OM asks first, saying that whoever runs it reads what you write ([ADR-0468](decisions/ADR-0468-a-one-to-one-chat-with-a-bot.md)).
- **The bot program comes as a folder that runs with Node 24 alone** (`node apps/bot/pack.mjs`, or the `bot` workflow's download). It is not signed and not a release ([ADR-0469](decisions/ADR-0469-the-bot-program-as-a-folder-that-runs-on-its-own.md)).
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-31 PHT — Message alerts for guests in a browser (not released)

- **Someone who joined by link and has not finished setup can turn on alerts for messages** while OM is closed. They start off, and channel alerts still need setup, so the inviter never learns which channels a guest follows ([ADR-0354](decisions/ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md)). The inviter's Beacon needs relay 0.7.0.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-31 PHT — Web app 0.5.0 and relay 0.7.0 (not released)

- **Web app 0.5.0, over 0.4.2:** communities, reply threads, channel alerts and several posters, Spanish and Chinese (machine-translated) and more. No rollback. Notes: [`docs/releases/om-web-0.5.0.md`](docs/releases/om-web-0.5.0.md).
- **A bot is paused when the person who added it leaves the group.** Nobody's messages reach it until an admin approves it again, and it never gets what was said meanwhile ([ADR-0463](decisions/ADR-0463-a-bot-whose-adder-left-waits-for-an-admin.md)). 0.4.2 and earlier have no bots; early test builds of 0.5.0 go on sending to the bot until they are updated.
- **Relay 0.7.0, over 0.6.0:** a queue for larger groups, channel alerts and followers, and kept files. One more storage migration (`v9`, a new class only). Owners update their Beacon from the app.
- Nothing was signed, tagged or published. Not independently audited; no security claims.

# 2026-12-30 PHT — Channel alerts in the Android app (not released)

- **The Android app can alert you about new channel posts.** The phone looks about every half hour, so the channel's service sees your network address that often; follower alerts stay off until you turn them on ([ADR-0364](decisions/ADR-0364-android-host-bridge-and-persistent-wake.md)).
- It adds one permission, to stay awake for a minute at most while it looks. Not tried on a real phone. Nothing was signed or published.

# 2026-12-30 PHT — Files on your Beacon, set up by sign-in (not released)

- **Settings > Your Beacon > More can set up file storage** in your own Cloudflare account, instead of adding it by hand ([ADR-0425](decisions/ADR-0425-the-beacon-keeps-the-pool.md)). Cloudflare may ask for a payment card.
- **Setup and update ask for the storage permission too**, and you can switch it off on Cloudflare's screen. Without it, or without R2 in your account, your Beacon is made as before.
- Tried in tests, not against a live Cloudflare account. Nothing was signed or published.

# 2026-12-30 PHT — Channel alerts, follower count and names by choice (not released)

- **Alerts while OM is closed.** For posts others make in your channel (on), and for channels you follow (off until you turn them on, for one channel or all, after a warning). Your own delivery service does the watching, so it needs this update.
- **A channel's owner sees about how many follow.** A follower's name shows only if they allow it, for one channel or all.
- New design rule: a choice about many things gets one setting for all and one on each thing ([ADR-UIUX-0027](docs/ux-design/design-decisions/ADR-UIUX-0027-blanket-and-per-item-choices.md)).
- Tried in tests, not on real phones or live delivery services. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-30 PHT — Posting from a second device, and names in channels (not released)

- **Someone who posts in a channel can post from a second device too.** They follow the channel there and ask again; the owner sees one person ([ADR-0444](decisions/ADR-0444-several-people-post-in-a-channel-from-their-own-beacons.md)). Their delivery service needs this update.
- **They may add a name that readers see beside their posts.** Empty unless they type one, and the owner can leave it out.
- Tried in tests, not on real phones or live delivery services. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-30 PHT — Keep group files, stop sharing posts, unread for channel owners (not released)

- **"Keep in your files" now works on files in group chats** too, never on view-once or disappearing ones ([ADR-0419](decisions/ADR-0419-the-storage-pool-file-list-and-keys.md)).
- **Someone who posts in another person's channel can stop sharing their posts.** Their delivery service deletes them, and they cannot post in that channel from it again ([ADR-0444](decisions/ADR-0444-several-people-post-in-a-channel-from-their-own-beacons.md)).
- **A channel's owner sees an unread count** for what others posted.
- Fixed a browser test that failed now and then: it asked the agent to send before the new choice had landed.
- Tried in tests, not on real phones or live delivery services. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-30 PHT — Gestures on touch laptops; mouse and keyboard ways to the same actions (not released)

- **A finger gets the message gestures on any screen,** a touch laptop included ([ADR-UIUX-0026](docs/ux-design/design-decisions/ADR-UIUX-0026-gestures-follow-the-pointer.md)).
- **Right-click a message** for reactions and actions. Arrow keys move between messages, Enter opens that menu, and R, F, E, I and Delete act on the focused message. Up in an empty box edits your last message; Alt+Up and Alt+Down change chats.
- **Swipe a chat in the list** to pin it or archive it; the row menu now offers Archive too. A finger can drag a sheet down to close it, and a mouse wheel zooms a photo.
- **For the release note:** swiping a chat left now archives it on this device.
- Tried in tests and headless browsers, not on real touch laptops, phones or screen readers. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-29 PHT — Hold a message, or swipe it (not released)

- **On a phone, a swipe the other way from reply shows a message's details** ([ADR-UIUX-0025](docs/ux-design/design-decisions/ADR-UIUX-0025-message-gestures-and-the-lifted-menu.md)).
- **Tap or hold a message and it lifts**, with reactions above and actions below. The word you held is selected, and you can copy just part of a message.
- **Reactions offer your own recent and most used emoji**, and "More emoji" has any other. That history stays on your device.
- Tried in tests and a headless phone-size browser, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-29 PHT — Several people can post in a channel (not released)

- **The owner can let others post** ([ADR-0444](decisions/ADR-0444-several-people-post-in-a-channel-from-their-own-beacons.md)). A follower chooses "Ask to post" and sends the owner the link; the owner opens it and confirms. Each poster's posts stay on their own delivery service, and readers collect them from there. The owner can take back any post and can remove a poster.
- **Readers can see each poster's delivery service address**, and which posts came from it.
- **For the release note:** older builds show only the owner's posts, and cannot restore a backup that holds a posting key.
- Tried in tests, not on real phones or live delivery services. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-29 PHT — A forward names who wrote it (not released)

- **A forwarded message says "Forwarded from" and the name the first writer chose for themselves** ([ADR-0442](decisions/ADR-0442-a-forward-names-who-wrote-it.md)). It is on unless you turn it off, in Settings > Privacy or for one forward. It never shows your name for them.
- **You can ask not to be named:** turn off "Let forwards of my messages show my name". Other apps can ignore this, and a name on a forward cannot be checked.
- **For the release note:** 0.4.2 and earlier show no label, may not be able to forward a message carrying the new one, and do not honour the ask not to be named.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-29 PHT — "Forwarded" on a message, if you choose (not released)

- **When you forward, you can switch on "Mark as forwarded"** ([ADR-0440](decisions/ADR-0440-a-forwarded-label-when-the-forwarder-chooses.md)). The new message then shows "Forwarded". The switch is off unless you turn it on.
- **For the release note:** older builds show the message without the label.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-29 PHT — "Introduced by" on a shared contact (not released)

- **When you share a contact, you can choose to say it is from you** ([ADR-0435](decisions/ADR-0435-introduced-by-on-a-shared-contact.md)). Their request then reads "Introduced by" and your name. The switch is off unless you turn it on.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Reply threads in groups (not released)

- **Reply in a thread** under a group message ([ADR-0426](decisions/ADR-0426-reply-threads-in-groups.md)). The replies stay under that message, which shows how many there are and how many are new.
- **For the release note:** older builds do not show messages sent into a thread, so everyone in a group needs the update.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Remove someone from a community (not released)

- **The maker of a community** can remove a member, and add them back, on a group's Community page ([ADR-0424](decisions/ADR-0424-the-maker-of-a-community-can-remove-a-member.md)). Removal does not take them out of any group.
- **For the release note:** older builds show no community, so everyone in one needs the update.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Files in scheduled messages (not released)

- **A scheduled message can hold files**, photos and voice notes, with or without words ([ADR-0423](decisions/ADR-0423-a-scheduled-message-can-hold-files.md)). They stay on your device until the time comes.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Lists while writing (not released)

- **Start a line with "- " or "1. "** and the message shows it as a list ([ADR-0150](decisions/ADR-0150-v1-offline-local-rich-lists-and-native-reference-targets.md)), in chats and groups. A new line carries the list on; a new line on an empty item ends it.
- Older builds show the same words with the "- " and numbers as typed.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Schedule a reply (not released)

- Choosing Reply now puts the cursor in the writing box, so you can type at once.
- A chat you have never written in, such as a friend who joined with your link while OM was closed, now shows as unread.
- **A reply can be scheduled** ([ADR-0418](decisions/ADR-0418-a-scheduled-message-keeps-its-topic-and-mentions.md)). If the message it answers is deleted before then, your words still go, without the quote.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Rename a community (not released)

- A request to join a community can be made again after its group leaves and comes back.
- **The maker of a community** can give it another name, from a group's Community page ([ADR-0415](decisions/ADR-0415-communities-first-version.md)). Members and people in its groups see the new name.
- **When one person's Beacon is down or full, the others in a group still get your messages at once.** Before, everything after that person waited too.
- **A group message waiting for the network no longer keeps the phone busy.** The retries piled up; now there is one every two seconds.
- The options of a group topic close when someone else archives it, instead of coming back for the next topic you open.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Scheduled messages keep their topic and names (not released)

- **A message scheduled in a group topic** goes to that topic ([ADR-0418](decisions/ADR-0418-a-scheduled-message-keeps-its-topic-and-mentions.md)); before, the choice was not offered there. The people named with @ are still named when it goes out; someone who has left is not.
- **Two tabs:** OM open in two tabs, or in a tab and the installed app, could lose messages: one shown as sent never arrived, one received was gone after a reload. Only one window runs OM now; opening or returning to another moves it there, and "Use OM here" does it by hand.
- A phone or computer you add to your account now shows the topics of your groups and the community they are part of, also where you are not an admin.
- A group that gets a new name is listed under that name in its community too.
- Someone you just added, or a group you just made, is at the top of your chats; before, it fell to the end until the first message once you had any group.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — A community list, the new title and warmer waits (not released)

- **Communities:** a "Communities" row above the chats, shown only when you have one, lists each community and its groups.
- **Title and first screen:** "OM: the chat app that’s truly yours"; "Say hi to the people you love" and five more lines take turns.
- **Waiting screen:** more lines, some of them playful tips, and two bubbles that say hi.
- **Play store draft:** the app name is "OM" and the short description is the new title (Play names stop at 30 characters).
- **Phones:** a tap on Send, Post or Create just after a screen slid in could land beside the button and do nothing. Fixed.
- **Scheduled messages:** one you cancelled or took back to edit while an earlier one was still going out could be sent anyway. Fixed.
- **Forwarding:** Cancel now stops the messages not sent yet; before, they all still went.
- **Editing a scheduled message** no longer replaces what you had already typed; both stay.
- **A file sent just before opening another chat** no longer stays in the box as if unsent, and the reply it answered ends.
- **Scheduling a very long message** now says why it can't be done.
- **Voice and video messages:** a phone call that takes the microphone no longer loses the recording or freezes the bar: what was said goes to review. Discard pressed before the microphone was allowed now holds. A full minute of video, and voice notes up to about 15 minutes, fit what a Beacon takes; before, they were recorded and then refused as too big.
- **Files on a slow connection:** a file that needed more than 20 seconds was stopped and started over, forever; a download was too. Both now get time for their size, and messages go in and out while a file is on its way.
- **A refused file** can be sent again from the box. Before, every further Send in a group failed until the file was removed and picked again.
- **Photo viewer:** a photo that could not be fetched is tried again when you come back to it.
- **View once:** leaving the chat while it is still being fetched no longer uses it up unseen.
- **Long file names** keep their ending (such as .pdf), so the file still opens where it is saved.
- **A file refused because your Beacon was full** goes out when you press Retry later. Before, Retry always failed and the file was gone.
- **Attaching on an iPhone:** the file chooser is kept in the page until you have chosen, so a choice should no longer be lost (seen in the code, not on a phone).
- **Voice and video messages your browser can't play** now offer a download, with a name that opens elsewhere. Before, the player just stayed silent. Pressing Stop on a GIF no longer says a download started.
- **Adding files:** two choices made quickly both stay in the box, a file already sent no longer comes back into it, and files past the eighth are said to be left out instead of vanishing.
- **Editing a message** keeps your new wording if the change could not be made yet.
- **Search** now finds a file sent in a group by its name, as it does in a chat.
- **Search:** choosing the same message again in the open chat brings it into view again; before, nothing moved.
- **While a message is going out,** a reply you start stays, and what you type stays without the sent words in front of it, in chats and groups.
- **Editing a message:** Save with nothing changed no longer marks it Edited, and a slow save no longer closes the edit you opened next.
- **Mentions:** someone you picked with @ is still mentioned when you leave the chat and come back to the draft, and naming someone who has since left the group no longer stops the message.
- **Replying:** if the message you are answering is deleted or disappears, the reply ends and your words stay; before, Send kept failing.
- **Search results** of a long message show the words that matched, also when it has several paragraphs; before, they could show only its beginning.
- **Forward to** no longer lists people you blocked or who closed their identity, since nothing can be sent to them.
- **Picking several messages:** tapping a message picks it; before, only the small tick beside it worked, and a tap could open a link or photo instead.
- **Waiting screen mark:** it was drawn too large (a size the drawing did not accept). Fixed.
- **Group topics:** opening a topic, or going back to all messages, shows the newest one and no longer says "New messages" when nothing arrived.
- **Group topics:** coming back to a group with unread messages outside the topic you left open shows the whole group. Before, they were marked read without being shown.
- **Live location:** if ending a share whose time is up did not work, OM tries again each minute. Before, the last place could stay with the other person until you reopened OM.
- **Polls:** when one can't be made (slow mode, for example), the poll sheet now says why. The reason was hidden behind it.
- **Group limits:** changing what someone may do keeps the time their limits end. Before, saving made them last until lifted.
- **Unread:** a message that came to the chat you left open while OM was in the background was marked read without being seen, so it showed as nothing new if the phone closed OM meanwhile. Fixed.
- **Communities:** a group you asked to join still says "Waiting for an admin" when you come back, and one whose link has ended no longer offers "Ask to join".
- **Back online:** after a change of network, new messages could wait up to a minute behind a connection that had died unnoticed, and OM took up to ten minutes to connect again after a longer time offline. It now looks and reconnects at once.
- **Group topics:** a busy group could stop accepting topic changes after about 4000 messages sent into topics. Those messages no longer count.
- **Group topics:** someone let back into a group sees its topics with the names they have now. Before, they kept the old ones.
- Tried in tests, not looked at on a screen. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-28 PHT — Files others sent, from your other device (not released)

- **A file someone sent you** ([ADR-0416](decisions/ADR-0416-a-received-file-asked-for-from-your-own-device.md)): once their Beacon has dropped it, tapping it asks your other devices. One that opened it puts it on your own Beacon, and only your devices are told where. Open OM there, then tap again. The sender learns nothing.
- Devices now keep a sealed copy of files you open, at most 64 MiB and 256 files on each, only when you have more than one device. Deleting a message removes its copies.
- Tried in tests with two devices, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Read on one device, read on the others (not released)

- **Opening a chat** ([ADR-0409](decisions/ADR-0409-a-chat-read-on-one-device-is-read-on-the-others.md)): a chat or group you look at on one device is marked read on your others, and a running OM closes its notice if nothing else is unread. A chat left open on screen counts as read. Privacy levels above Recommended send nothing.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Your own devices do not ring each other (not released)

- **Your own devices** ([ADR-0408](decisions/ADR-0408-your-own-devices-do-not-ring-each-other.md)): what you write on one device no longer raises "New message" on your others. Replying marks that chat read on them, and a running OM closes its notice. A closed phone keeps a notice it already shows until OM is opened.
- Tried in tests, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Your own files from your other device (not released)

- **A file you sent from another device** ([ADR-0407](decisions/ADR-0407-a-file-asked-for-again-from-your-own-device.md)): once your Beacon has dropped it, tapping it asks your other device to put it back. Open OM there, then tap again. It does not cover files other people sent you, or files from before the device was linked.
- Tried in tests with two devices, not on real phones. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Open in maps, Status fixes, cleared notices (not released)

- **Open in maps**: a shared place has a button on an Android phone, iPhone or iPad. It hands the point to the maps app only when tapped.
- **Status**: the phone's Back button now leaves it for the chat list, and its row and cards match the other screens.
- **Notices**: opening OM clears its "New message" notice on that device. It does not clear notices on your other devices.
- Not tried on a real phone. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Status and live location (not released)

- **Live location** ([ADR-0405](decisions/ADR-0405-status-and-live-location.md)): share where you are with one person for 15 minutes, 1 hour or 8 hours, with Stop on every screen. It only moves while OM is open on screen.
- **Status** (same record): a short text to the people you pick, gone after a day. No views or reactions. Text only.
- Not tried on a real phone. Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-27 PHT — Group link setup says what comes next (not released)

- **Joining by a group link**: someone setting up from a group link is told they can ask to join once set up. Nothing else changed.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — View once in groups (not released)

- **View once in groups** ([ADR-0404](decisions/ADR-0404-view-once-in-groups.md)): each member can open the photo, video or voice recording one time. A screenshot can still keep it.
- **Paste into a group**: a copied picture, GIF or file can be pasted into a group's message box, as in a one-to-one chat.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — Online and last seen (not released)

- **Online and last seen** ([ADR-0403](decisions/ADR-0403-online-and-last-seen.md)): off until you turn it on (Settings, Privacy), and mutual. In a one-to-one chat you then see when the other person has OM open, or when they last did. Each person's own Beacon answers; nothing is sent to anyone.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — Video messages (not released)

- **Video messages** ([ADR-0402](decisions/ADR-0402-video-messages.md)): record up to a minute from a chat or group's "+" menu, watch it, then send. It plays only when pressed, and an older app shows it as an ordinary video file.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — Sharing a contact (not released)

- **Share a contact** ([ADR-0401](decisions/ADR-0401-sharing-a-contact.md)): if a person turns on contact sharing (off by default, Settings, Privacy), their contacts can pass their card to someone else, who can ask to connect. Nothing is sent until that person presses Connect. Turning sharing off stops every card already shared.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — View once (not released)

- **View once** ([ADR-0400](decisions/ADR-0400-view-once.md)): send a photo, video or voice recording that the other person can open a single time, in a one-to-one chat. It is not backed up, forwarded or exported, and a screenshot can still keep it. An older app does not show such a message.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — Message sounds and GIFs (not released)

- **A sound for new messages** ([ADR-0398](decisions/ADR-0398-a-sound-for-new-messages.md)): a short chime made on the device, silent for muted chats and the chat on screen. It follows the notifications switch until you choose in Settings, Notifications.
- **GIFs** ([ADR-0399](decisions/ADR-0399-sending-gifs.md)): send one as a file, or paste it into a one-to-one message box; it plays in the chat when you press Play. There is no GIF search, so nothing you type goes to a GIF service.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-26 PHT — @everyone in groups and notes to self (not released)

- **Notes to self** below the chat list ([ADR-0397](decisions/ADR-0397-notes-to-self-on-this-device.md)). Kept on this device only: not sent, synced or backed up.
- **`@everyone` in a group** calls on every member ([ADR-0396](decisions/ADR-0396-everyone-in-a-group.md)): anyone in a group of up to 32 members, admins and owners above that. It shows the "@" mark in the chat list, muted or not. An older app shows it as words.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-25 PHT — Pins, unread marks, starred messages, folders and a Safari question (not released)

- **Pin a chat or mark it unread** ([ADR-0384](decisions/ADR-0384-pin-a-chat-and-mark-it-unread-on-this-device.md)), from the chat's row, its details or the group's page.
- **Star a message** and find it in Starred messages ([ADR-0385](decisions/ADR-0385-starred-messages-on-this-device.md)).
- **A new Beacon gets an address that cannot be guessed** from the account's name ([ADR-0390](decisions/ADR-0390-beacon-names-that-cannot-be-guessed.md)). Existing Beacons keep theirs.
- **Folders** for chats, groups and channels ([ADR-0386](decisions/ADR-0386-folders-for-chats-on-this-device.md)).
- Pins, unread marks, stars and folders stay on this device only: not sent, not in a backup, not on your other devices.
- **On an iPhone or iPad, the Home Screen app asks "Already set up in Safari?"** on first run, and the Add a device page can copy its link ([ADR-0389](decisions/ADR-0389-already-set-up-in-safari.md)).
- **The app says when your Beacon is unusually busy** and offers the move to a different Beacon ([ADR-0391](decisions/ADR-0391-unusually-busy-beacon-and-the-move.md)). Nothing moves by itself.
- **Fixed:** moving no longer sends someone you blocked the new routes, and their chat no longer holds the move up.
- **A group you were mentioned in shows an "@" mark** in the chat list, muted or not ([ADR-0393](decisions/ADR-0393-mention-mark-in-the-chat-list.md)). A muted group still sends no notification.
- **Chat wallpaper** in Settings, Appearance, More ([ADR-0394](decisions/ADR-0394-chat-wallpaper.md)). It stays in this browser.
- **Message info** on a message you sent in a one-to-one chat: when it was sent, and when this device got its delivery and read receipts ([ADR-0395](decisions/ADR-0395-message-info.md)). Kept on this device only; earlier messages show no receipt time.
- Delivery and read receipts are in the 2026-12-24 relay 0.6.0 entry below.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-25 PHT — Group calls can be started and joined (not released)

- **Group calls can now be started and joined** by whoever may send messages in the group ([ADR-0382](decisions/ADR-0382-who-may-start-a-group-call.md)). Each device in a call has its own tile; a person's further device reads as the same person.
- A newcomer or a reloaded app finds a running call ([ADR-0383](decisions/ADR-0383-a-running-group-call-is-found-by-late-devices.md)). Members on older versions do not tell newcomers about a call.
- **Fixed:** one member's clock could block others' edits, reaction removals and vote changes in a group.
- Help for calls on restricted networks and past 4 devices is built into setup but off ([ADR-0381](decisions/ADR-0381-setup-turns-on-help-for-calls.md)), so not every call connects.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-25 PHT — Help for calls comes with the Beacon (built, switched off; not released)

- **Setting up or updating a Beacon can now also turn on what calls need**: carrying group calls with more than 4 devices, and connecting calls across networks that block them ([ADR-0381](decisions/ADR-0381-setup-turns-on-help-for-calls.md)). It is made in the person's own Cloudflare account by the same sign-in. A Beacon that is there already can turn it on in Settings, Your Beacon, More.
- If Cloudflare refuses, for example because it wants payment details first, the Beacon is set up all the same and OM says what may not work. The monthly stop at 900 GB is unchanged.
- **It is off in every build** until OM's sign-in at Cloudflare lists the extra permission. Until then the sign-in is exactly as before.
- Not tried on a real Cloudflare account.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-24 PHT — Groups reach all of a person's devices (not released)

- **A group now appears on a person's other linked devices by itself**, whether it was joined before or after linking ([ADR-0380](decisions/ADR-0380-a-persons-other-device-joins-their-groups.md)). Nobody has to approve it, except in groups where an admin approves new devices.
- **Everyone in the group needs this version first.** Until then the group stays as it is, and its page says whose app it waits for.
- A device that was removed from an account now also leaves its groups by itself.
- Messages from before the device joined a group do not come with it.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-24 PHT — New chats reach all of a person's devices (not released)

- **A chat begun after linking now appears on the other linked devices**, with its messages, in both directions ([ADR-0378](decisions/ADR-0378-a-chat-begun-after-linking-reaches-the-other-devices.md)). Both devices need this version. Devices linked earlier catch up if they share a chat; two that share none must be linked again.
- A removed device gets no new chats or messages.
- Groups follow in the entry above.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-24 PHT — One Beacon for all of a person's devices; relay 0.6.0 (not released)

- **A second device uses the first one's Beacon** ([ADR-0377](decisions/ADR-0377-one-beacon-per-person-and-nothing-left-behind.md), decision 1), with no Cloudflare sign-in: on the first setup page choose "I already use OM" and scan the other device's code. The new device makes its own admission secret and sends only its hash, sealed; the approving device has the Beacon admit it. Removing the device from the account ends it there.
- **Relay 0.6.0, over 0.5.0:** device admissions (`om.devices.v1`, `/v1/devices`, [home-api 3.7](spec/protocol/home-api.md)). No storage migration. An owner updates their Beacon once before another device can share it; an older one is recognised and said to need the update.
- **Messages show ✓✓ when the other person has them** ([ADR-0387](decisions/ADR-0387-receipts-that-never-ring.md)). The receipt never makes a notification: relay 0.6.0 adds a quiet deposit for it, and with an older Beacon it goes along with the next message. Several messages share one receipt. Hardened and Maximum Privacy send none; groups have none.
- **Read receipts**, off until you turn them on in Settings, Privacy ([ADR-0388](decisions/ADR-0388-read-receipts-off-and-mutual.md)). One switch for both directions: you see others' only while you send yours. One-to-one chats only.
- **Setup never makes a second Beacon by itself**, and a backup in the same Cloudflare account is refused (decisions 2 and 5).
- **Deleting a profile leaves nothing behind** (decision 3): its channels, its other devices' access and its mailboxes go from the Beacon before the copy on the device, and "Remove my Beacon too" follows when nothing else uses it. What could not be removed is named, with how to do it by hand. A contact now sees that a profile was closed. Deleting no longer stops half way in a browser without a working service worker.
- **An invited person who already uses OM** is asked before anything is made, and can later choose "Use my existing OM instead": the new account is closed, the people in it are told, and the device is linked to the existing one (decision 4). The delete page no longer tells everyone that they have not finished setting up. After the sign-in for a backup Beacon, its answer is no longer folded away.
- Nothing was signed or published. Not independently audited; no security claims.

# 2026-12-24 PHT — Web app 0.4.1: typed words are kept (not released)

- **Web app 0.4.1, over 0.4.0:** typed text is no longer lost in cases found where the app or a message box is replaced, a channel post is sending, or OM is locking. Notes: [`docs/releases/om-web-0.4.1.md`](docs/releases/om-web-0.4.1.md).
- Setup for your own Beacon says "Continue to Cloudflare" and explains what a Beacon is ([ADR-0376](decisions/ADR-0376-setup-names-cloudflare-and-explains-the-beacon.md)); a new plain article, [`docs/HOW_OM_WORKS.md`](docs/HOW_OM_WORKS.md). Invited people see the same words.
- The web app's version is now 0.4.1 (the Android host takes its version from it). It goes with relay 0.6.0 (above).
- Nothing was signed or published as 0.4.1. Not independently audited; no security claims.

# 2026-12-23 PHT — Release notes for relay 0.5.0 and web app 0.4.0 (not released)

- **Web app 0.4.0:** invite-first joining with guests, group files, links and moderation, channels, the new settings and alerts area, and updating the delivery service from the app. Notes: [`docs/releases/om-web-0.4.0.md`](docs/releases/om-web-0.4.0.md).
- **Relay 0.5.0, over 0.4.0:** guest passes and hosted guests, with closure notice and cleanup (ADR-0354); counting of the day's free use, holding work back in steps at 80, 90 and 97 percent (ADR-0356); a read, for the owner only, of the release it runs, used by the in-app update (ADR-0358); and storage for the owner's channels (ADR-0365, `OM_PUBLICATIONS=0` switches it off). Two more storage migrations (`v7`, `v8`); queues, messages, blobs and keys are kept.
- The web app's version is now 0.4.0 (the Android host takes its version from it).
- Release builds are optimised for size (`opt-level = "s"`), with the cryptography crates kept at 3. The groups module is now +1,672,697 bytes (+453,765 gzipped) over the base Core, inside the ADR-0187 limit of +2,169,546 (+652,950); it was about 3 percent over. The limit is unchanged.
- Nothing was built, signed, tagged or published. Not independently audited; no security claims.

# 2026-12-22 PHT — Invites add by themselves; the undo countdown (ADR-0361)

- A new invite adds its first user without asking, for a day; the switch on the invite turns this off. The chat says they joined with your invite and offers Block.
- Blocking a message request happens at once and can be undone. Accept shows "Added" while Undo is offered. Undo is a quieter gray button that turns disabled as the time runs out, leaving OM sends the choice instead of losing it, and a contact can be blocked before the connection has completed. Block now takes one press.

# 2026-12-22 PHT — Message requests, undo, fewer cards (ADR-0360)

- Requests through your public address wait on their own page; invite-link requests stay on top of the chat list. Accept and Block can be undone for 10 seconds, and ignored requests can be shown again.
- The chat list no longer shows the What's new card or the 80% free-use alert, and the notifications card waits while an alert is showing.

# 2026-12-22 PHT — One alerts area at the top of the chat list (ADR-0359)

- **Direction (operator):** system alerts and their actions come out in one place. One registry with priorities (`apps/web/src/core/systemAlerts.ts`): one alert at a time, at most one button, "Not now" where safe, back later if still true.
- **First alerts:** new messages waiting, photos and files waiting and most of today's free use gone (ADR-0356); a Beacon update ready, with "Update" (ADR-0358); the guest's finish-setting-up bar (ADR-0354), which now has "Not now". Not released.

# 2026-12-20 PHT — Web app 0.3.3: "Sign in with Cloudflare" can create the delivery service (Workers Admin scope)

- **Cause (from the operator's HAR of the first live sign-in):** sign-in, token exchange and the pass-through's first three calls worked; the Worker upload (`PUT .../workers/scripts/om-relay`) then got Cloudflare's `403 "No access to the specified resource."`. OM's client asked for `workers-scripts.edit`, the Editor role, which cannot create Workers (Cloudflare's consent text: "use Workers Admin for that"), and the account had no `om-relay` yet.
- **Fix (operator):** OM's OAuth client now lists `workers-scripts.admin` (Workers Admin) and `account-settings.read`; `apps/web/.env.production` asks for exactly those. The grant stays account-wide and is revoked right after setup (ADR-0130 rule 2, ADR-0349 follow-up 2026-12-20). Notes: [`docs/releases/om-web-0.3.3.md`](docs/releases/om-web-0.3.3.md).

# 2026-12-20 PHT — Web app 0.3.2: "Sign in with Cloudflare" works from the web through a setup pass-through (ADR-0353)

- **Cause:** a real sign-in on om.lonunjie.org showed Cloudflare's API refuses calls made from a web page (CORS preflight 400, no allow-origin) while sign-in, token exchange and revocation work. **Fix (operator: "build the passthrough"):** a Pages Function on the site that serves the web app, at `/cf-setup/client/v4`, forwards only the installer's six API calls, only for OM's delivery-service names, only from OM's own page, and keeps and logs nothing. It ships in every release folder (`functions/`, covered by `SHA256SUMS` and the provenance) and `deploy/site-stage.mjs` puts it at the website repository's root. Licence AGPL-3.0-or-later (OM-operated provisioning code, LICENSING_AND_CONTRIBUTION_POLICY section 1).
- **Setup page:** "Sign in with Cloudflare" is the first choice again, "Set up with Cloudflare and GitHub" the other way; the account-wide permission and the pass-through sentence are behind the info button. `apps/web` 0.3.2; notes [`docs/releases/om-web-0.3.2.md`](docs/releases/om-web-0.3.2.md).
- **Build:** `pnpm typecheck` passes again (the e2e test pages now load Vite's client types, which the forwarded-call test page needs for its worker import); `machine/adr_index.json` regenerated.

# 2026-12-19 PHT — Web app 0.3.1: "Sign in to Cloudflare" says why it stops; fewer words on setup

- **Cause of the "reload":** Cloudflare's sign-in page refuses OM's request with `invalid_scope` (OM's registered OAuth client is not allowed `workers-scripts.write` or `account.read`) and sends the person straight back. The client lists `workers-scripts.edit` and `account-settings.read` (Workers Editor, Account Settings Read), so the build now asks for exactly those, which Cloudflare's sign-in page accepts. The app now says Cloudflare turned the sign-in down and that the fault is ours; a return is never mistaken for a fresh page load, and the pending sign-in is kept in localStorage so a phone that returns in another window still finds it.
- **Clean setup (operator, 2026-12-19):** page one is a title and big choice cards, Easy: "Use Cloudflare login" and "Use your Cloudflare account + GitHub"; Advanced: "Install on your own server" (coming later, not pressable). Each card has at most one short line (the Cloudflare one is the account-wide permission, ADR-0130 rule 2); details open from an info button. `apps/web` 0.3.1; notes [`docs/releases/om-web-0.3.1.md`](docs/releases/om-web-0.3.1.md).

# 2026-12-19 PHT — Web app 0.3.0 for a private test of "Sign in to Cloudflare"

- `apps/web` version 0.3.0, so the release script can sign and stage it for the operator's private test of the Cloudflare sign-in setup (ADR-0349). Not a public release (ADR-0340). Notes: [`docs/releases/om-web-0.3.0.md`](docs/releases/om-web-0.3.0.md).

# 2026-12-19 PHT — Dev-stage rule: maturity gates move to the stability phase (ADR-0347); archive repack (ADR-0348)

- **Direction (operator, 2026-12-19):** during construction and the first real releases, maturity gates are not release blockers: independent or human audits and reviews, second independent implementations, foreign importers, real-device and real-user runs, participant studies, live drills and continuous fuzzing belong to the stability phase. Every gate in `machine/architecture_verification_gates.jsonl` now has `stability_criteria` and `independence.stability`; the validator and `verification/GATE_PASS_CRITERIA.md` know the phase. AGENTS.md and ROADMAP.md say it plainly. The constitution does not move: consent first, things that reveal something to others start off, and the beta keeps "not independently audited; no security claims".
- **Beta declaration:** `om-open-beta-1` now lists `portability` (archive export, import and repack), `expressive_media` and `local_delivery`, all already on in release builds.
- **Repack:** Settings > Import and export > "Update this archive" saves a new copy of an opened archive in the newest format and protection. Core verifies the old archive in full, keeps its content exactly, never removes protection, reads the new copy back with every new key before handing it over, and never sees the passphrase. The original file is untouched. Library `om_archive_reader::repack`, Core op `repack`, tests including byte-for-byte reproduction of the committed vectors. See `2026-12-19-archive-repack-and-dev-stage-rule.md`.
- **Roadmap:** plugins and bridges come by user request after launch; their foundations stay.

# 2026-12-19 PHT — Messages written a week offline still arrive; plugins and bridges after the first real release (ADR-0345)

- **Delivery:** a 1:1 message that waited on the device for more than a day (no signal, or the contact's Home unreachable) is now sealed afresh before it goes out, with the same message identity. Before, a message written a week without signal was refused by the Home as expired and showed as failed, and one that waited six days was kept at the Home for one day only. A Home that refuses a run-out wrapper gets a fresh one instead of failing the message. Short outages still resend the exact same bytes. See `2026-12-19-queued-messages-sealed-afresh.md`.
- **Roadmap:** plugins and bridges no longer block the first real release (ADR-0345); the plugin-frame hosting question stays open for the operator.

# 2026-12-19 PHT — Plugins and bridges checked for packaging: not ready

- **Roadmap:** packaging plugins and bridges into release builds was the next item. Neither is built enough: nothing runs plugin code yet (no web plugin runtime on a separate site, no device vault signer, no install from a link), and no bridge endpoint exists for a person to run. Nothing was packaged; the roadmap rows now say what is missing. See `2026-12-19-plugins-and-bridges-not-packageable.md`.

# 2026-12-19 PHT — Archive encryption reviewed by AI (ADR-0344)

- **Review:** the protected-archive encryption (`OMA-ENC-1`, ADR-0310) had an AI cryptographic review at the operator's direction (as for group calls, ADR-0293); twelve findings, one fixed: Core now accepts a passphrase salt only once and only if it issued it, so no two archives can share a passphrase wrap key. That review replaces the independent-review criterion for the archive encryption in V-014. The beta still says "not independently audited; no security claims". V-014 still needs two independent implementations round-tripping the archive.

# 2026-12-19 PHT — Same-Wi-Fi delivery in release builds (ADR-0343)

- **Release modules:** the Core side of same-Wi-Fi delivery (the per-contact choice, the LAN key fetch, 1:1 message envelopes, file-transfer reducers, the frame codec, the sealed signal and typing hints; ADR-0336, ADR-0339) is now inside both release Core modules, through new `local-delivery` features in `om-core` (allowed under the production marker) and `om-wasm`.
- **Release builds:** the web host moved out of the engineering-only folder (`apps/web/src/host/lan`) and is composed over the release module, so a contact's sheet in production and signed release builds offers "Find each other on the same Wi-Fi" with "Connect now", and an open channel carries messages, files offered straight from a device and typing hints. Every contact stays off until the person turns it on, and the choice is available only under Recommended protection. No public release is made. A run on two real devices over real Wi-Fi is still owed.

# 2026-12-19 PHT — History import and export in the release modules (ADR-0342)

- **Release builds:** exporting your chats as a file (readable, or an OM archive, plain or protected with a passphrase or recovery key) and opening an archive read-only (ADR-0256) are now inside both release Core modules, and Settings > Import and export is on in production and signed release builds (ADR-0340). No public release is made. V-014 evidence (independent review of the archive encryption) stays due before the first real release.

# 2026-12-19 PHT — Stickers and reactions in the release modules (ADR-0341)

- **Release builds:** stickers, custom emoji and reactions (ADR-0250) are now inside both release Core modules and on in production and signed release builds, like the other built features (ADR-0340). One-to-one chats get them on the base module; Rooms on the groups module. The separate expressive artifact is no longer loaded by the web app. No public release is made. V-012 parser evidence stays due before the first real release.

# 2026-12-19 PHT — Construction phase and roadmap; calls, group calls and larger Rooms on in release builds (ADR-0340)

- **Direction (operator, 2026-12-18):** OM is in its construction phase. No public release until internals are solid for most people; when one ships, every built feature ships on and maturity evidence is gathered after release. [`ROADMAP.md`](ROADMAP.md) records the phases, what an everyday person still needs, what never changes, and rules for realistic suggestions; AGENTS.md points to it. The 0.2.1 freeze and the 0.2.2 plan are superseded.
- **Release builds:** one-to-one calls, group calls and larger Rooms (profile 4, up to 512 devices) are on in production and signed release builds (`apps/web/src/core/canary.ts`); dev, harness and e2e bundles keep their flags. `om-open-beta-1` adds `calls` to its scopes. Scope engines and stickers stay off until packaged for a release build.
- **Report a problem:** the prefilled GitHub issue now carries the browser and system family as well as the version. OM sends nothing itself.

# 2026-12-15 PHT — Local delivery: permissions kept across a restart, and long codes as a few QR codes (ADR-0334, engineering only)

- **Engineering only:** a key-fetch permission sent to a contact for "Find each other on the same Wi-Fi", and the record of it on the device that sent it, now stay after either app restarts, in the device's encrypted storage and with the same expiry (7 days at most). They are deleted with the identity and never go into a backup or an export. The app no longer sends a new permission at every start. A "Connect now" code too long for one QR code is shown as a few QR codes, one at a time, and scanning them in any order joins them. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: "Connect now" in the engineering app (ADR-0323, ADR-0325, engineering only)

- **Engineering only:** the engineering app now shows "Find each other on the same Wi-Fi" and "Connect now" in a contact's sheet, with the camera to read the other person's code. When it starts, it sends a fresh key-fetch permission to each contact with the choice on, because a restart clears them. Before it uses a permission a contact sent, it asks Core whether this device really has no secure session with them. Not independently audited; no security claims.

# 2026-12-14 PHT — Room calls: the host's side of forwarding (ADR-0326, engineering only)

- **Engineering only:** in a Room call of more than 4 devices, the first device in the call's order whose own delivery service can carry calls now creates the call's forwarding room, seats only its own devices and its accepted contacts, hands each of them its own seat inside the encrypted call, takes a seat back at once when someone leaves, and deletes the room when it leaves. Someone who is not a contact of that device is never told where the call is carried. Group calls stay off in every release. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: "Connect now" with two codes (ADR-0325, engineering only)

- **Engineering only:** with "Find each other on the same Wi-Fi" on for a contact, the contact sheet shows "Connect now". Side by side, one of you shows a code and the other scans it, then you swap; a code can also be copied and pasted on a device with no camera. Each code works only for the two of you. Once connected, messages go straight across the Wi-Fi. The engineering app does not offer it yet. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: when the app sends the key-fetch permission (ADR-0323, engineering only)

- **Engineering only:** the app now sends the key-fetch permission only to contacts where you turned on "find each other on the same Wi-Fi", inside your encrypted conversation: when you turn it on, when a local channel to them opens, and once a day while the app runs. There is no new setting. When a local channel to that contact is open and this device has no secure session with them, the app uses a permission they sent to start one. No screen opens a local channel yet. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: the app side of the key fetch with a permission from the conversation (ADR-0321, engineering only)

- **Engineering only:** the app's Core binding can now send a contact the key-fetch permission inside the conversation, and an open local channel can use a permission the contact sent once: it fetches the sealed bundle, Core checks it and starts the secure session when none exists. Both directions run on one channel next to other transfers. Choosing when the app sends a permission, and keeping permissions across a restart, come later. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: the key-fetch permission travels inside the conversation (ADR-0321, engineering only)

- **Engineering only:** a device can now give a contact permission to fetch its key bundle on the same Wi-Fi, sent inside their encrypted conversation while both are online. Later, with the Home out of reach, the contact uses it once to fetch the bundle over the local channel and start a fresh secure session from it, so the two can write again. A session that already works is never replaced. The web app's local channel uses it in a later step. Not independently audited; no security claims.

# 2026-12-14 PHT — Local delivery: the key-bundle reply travels on a live LAN channel (ADR-0312, engineering only)

- **Engineering only:** the sealed key-bundle reply now moves over a LAN channel as one ordinary object transfer whose id is the request id, and the requesting device receives it, checks its digest and lets Core open and verify it once. The channel drivers hand these transfers aside so they cannot disturb another transfer. Carrying the capability to the contact (needs a wire decision) and starting a session from the bundle come next. Report: [`docs/reports/2026-12-12-lan-async-key-sealing.md`](docs/reports/2026-12-12-lan-async-key-sealing.md).

# 2026-12-14 PHT — Disappearing messages in 1:1 chats (ADR-0318)

- **Chats:** a 1:1 chat's details can set disappearing messages: off, 5 minutes, 1 hour, 8 hours, 1 day, 1 week or 4 weeks. New messages carry their expiry and are deleted from both people's devices, including their other linked devices, when it passes; the chat says when a timer is on. The other person's app follows the newest message, so they see a change with your next message. Disappearing messages are never put in a history backup and cannot be forwarded. Anyone can still copy a message before it goes. Rooms come later. Not independently audited; no security claims.

# 2026-12-14 PHT — Archive a chat on this device (ADR-0316)

- **Web:** a 1:1 chat's details can archive it. It leaves the chat list and waits under "Archived (n)" below it, and a new message, received or sent, brings it back, unless the chat is muted, which keeps it archived and counted quietly. The choice lives only on this device, sealed with its other local settings; nothing is deleted and nobody is told. Search still finds archived chats. Rooms and syncing archive to your other devices come later.

# 2026-12-14 PHT — Recovery: a web contact's wait counts the time the app was closed, with a veto-board check (ADR-0313)

- **Recovery:** when someone recovers after losing every device, a contact using OM on the web with Recommended privacy now counts the time its app was closed too, so the wait takes about 3 days instead of weeks. Before accepting the new device it reads the veto board at the person's Homes it already knew, and accepts only when every Home answered and none showed a veto. Hardened, Maximum and native apps keep the strict timer. Owner decision of 2026-12-12. Not independently audited; no security claims.

# 2026-12-14 PHT — Settings > Display: light or dark, text size, spacing and motion

- **Web:** Settings has a Display page. Each choice applies at once and stays in this browser only (never synced, sent or backed up), so it also applies before unlock: light, dark or match this device; text size in four steps (Standard, Large, Larger, Largest) that scale every rem-based size; Comfortable or Compact spacing, where Compact tightens the gaps between things but never the text or the 44px touch targets; and motion that follows the device or is always less. Stored values the app did not write fall back to the defaults field by field. Follows THEMES_FONTS_AND_PERSONALIZATION (density separate from theme, local presentation state) and MOTION_AND_PERFORMANCE (the user's reduced-motion choice wins).

# 2026-12-12 PHT — Local delivery: a contact's key bundle can be fetched over the local network (ADR-0312, engineering only)

- **Engineering only:** a device now answers a contact's key-bundle request on the same Wi-Fi with the bundle sealed to that contact's own delivery key, and the contact opens and verifies it once against what it already trusts. ADR-0280 is superseded. Carrying the capability to the contact and starting a session from the bundle come next. Report: [`docs/reports/2026-12-12-lan-async-key-sealing.md`](docs/reports/2026-12-12-lan-async-key-sealing.md).
# 2026-12-12 PHT — Groups: the invitation's profile moves to GroupInviteBody key 5 (ADR-0306)

- The Room's profile on an invitation was written as key 3, which the frozen group carriage vectors pin as an unknown key; it is now key 5 (keys 3 and 4 stay unknown). Nothing was released with key 3 (Rooms are hidden in signed releases). Found by `make verify`.

# 2026-12-12 PHT — Mute a chat on this device (ADR-0311)

- **Web:** a 1:1 chat's details can mute it for 8 hours, a week or until turned back on. The mute lives only on this device, sealed with its other local settings. While OM is closed the delivery service stops waking this device for that chat's mailboxes, and the chat list shows a quiet mark and counts new messages quietly. Messages still arrive. Rooms and syncing a mute to your other devices come later. Not independently audited; no security claims.

# 2026-12-12 PHT — Portable archives can be encrypted (ADR-0310, engineering only)

- **Engineering only:** the archive used to move an account can now be protected with a passphrase or a recovery key (`OMA-ENC-1`). The passphrase is turned into a key outside Core, so Core never sees it. A recipient type the app does not know yet, such as a future post-quantum key, is skipped but still protected against removal. The reader refuses archives that ask for an outsized key-derivation cost. The reference prototype and the app reader agree on all 75 shared cases. No screen offers it yet; the passphrase screens are next. Report: [`docs/reports/2026-12-12-encrypted-portable-archive.md`](docs/reports/2026-12-12-encrypted-portable-archive.md).
# 2026-12-12 PHT — Services and bridges: a squatted first control state no longer wins, and names lose invisible characters

- **Fix (services and bridges, not in releases):** a Room member could offer a competing first control state for a service or bridge id before the real one arrived, and the real one was then refused. Now a head carried by a member who holds the install or add-bridge right binds the id to that chain, as does the first accepted installation or mapping; other members can carry a first state only while the id has none, and once bound only that chain takes heads and records. Displayed names and offers also lose zero-width, filler and line-separator characters (joiners stay only inside emoji and non-Latin words). Notes N9-1 and N9-3 of the AI crypto review (an AI review at the owner's direction, not an independent audit). No wire change. No security claim.

# 2026-12-12 PHT — Settings: choose what happens to calls past the free allowance (ADR-0304 rule 4)

- **Web:** the person who set up their delivery service sees "Calls past the free allowance" under Settings > Message delivery: this month's use, when it starts again, and a choice between "End large calls" (the default) and "Keep going, billed up to my limit" with a whole-dollar monthly limit. Other devices and services set up by someone else see nothing and are never asked. Not independently audited; no security claims.

# 2026-12-12 PHT — Calls: Rooms get a call line in engineering web builds (ADR-0300)

- **Web (engineering builds only):** a Room can start or join a direct call of up to 4 devices from a line under its header, with each person shown by the name in your contacts, their connection state, and mute, camera and leave. People who aren't your contacts are reached only through your delivery service's private relay, or shown as unreachable. Core's call view now names each device's account for this. Group calls stay off in signed releases. Not independently audited; no security claims.

# 2026-12-12 PHT — Services and bridges as Room members (ADR-0309 slice 1)

- **Engineering only:** a Room admin can add a service or bridge whose signed head the Room already holds, one MLS leaf per endpoint, and remove it again. Every device proves each endpoint's leaf against that head and lists services and bridges apart from the people. A revoked endpoint stops all sending until it is removed, and people cannot be added while a service is in the Room. Release builds refuse both steps. Report: [`docs/reports/2026-12-12-room-service-members.md`](docs/reports/2026-12-12-room-service-members.md).
# 2026-12-12 PHT — Release 0.2.1 prepared: the device-link fix (ADR-0302), Rooms still hidden

- `apps/web` version 0.2.1. Release notes in plain words: [`docs/releases/om-web-0.2.1.md`](docs/releases/om-web-0.2.1.md). It carries main as of this commit: the device-link fix from AI review area 3 (F3-1 and F3-2), the per-ticket address request key (ADR-0308), the review's second-pass group fix (MLS external commits and unused proposal types refused) and the later group, call and Room work, all still off in a signed release (ADR-0301).
- Both devices need 0.2.1 to link (ADR-0302); the notes say so.

# 2026-12-12 PHT — Calls: the web client can connect a small group call directly (ADR-0300)

- **Web:** the web client has the connection layer for direct group calls of up to 4 devices: one encrypted connection to each other device, each frame sealed under the sender's own key, and relay-only connections toward people who are not contacts. No screen uses it yet, and group calls stay off for users. No security claim.

# 2026-12-12 PHT — Groups: the engine refuses an MLS external commit

- **Fix (groups, not in releases):** the real group engine accepted an MLS external commit, which brings a new leaf into a Room through the update path with no Add, so it read as "adds nothing" under any intent. With a GroupInfo exported by a current member, a device receivers still knew (for example a removed member's) could rejoin as a reader the roster does not list. A received Commit is now refused when it is an external commit or carries any proposal other than Add or Remove; settings changes stay refused. Found in the second pass on post-quantum groups stage 2 of the AI crypto review (an AI review at the owner's direction, not an independent audit). Report: [`docs/reports/2026-12-12-ai-crypto-review-pq-groups-stage-2.md`](docs/reports/2026-12-12-ai-crypto-review-pq-groups-stage-2.md). No wire change. No security claim.

# 2026-12-12 PHT — Calls: a Home owner can choose to end large calls or pay up to a limit past the free budget (ADR-0304)

- **Home:** the owner can now choose what happens when the month's free media budget is spent: end large calls (the default) or keep going, billed to their own Cloudflare account up to a monthly limit in whole dollars. The Home shows the month's use against the budget and when it resets. It never sees a card. The settings screen in the app comes later. No security claim.

# 2026-12-12 PHT — Calls: a Home can hand out TURN leases from its owner's Cloudflare account (ADR-0304)

- **Home:** with a Cloudflare Realtime TURN key in its settings, the Home gives calling devices short TURN credentials from Cloudflare for networks where devices cannot reach each other directly. Each lease is counted against the same monthly media budget as call forwarding before Cloudflare is asked, and leases stop when the budget is spent. Cloudflare learns nothing about who asked. Off unless the owner adds the key; setup is in the Home README. No security claim.

# 2026-12-12 PHT — Tests: the group-call removal test passes on the real group engine

- **Tests:** `removing_a_member_from_the_room_takes_it_out_of_the_call` picked the first entry of the device's change journal, which on the real engine could be an older, finished change. It now picks the change still in flight, as every test using that helper meant. All 34 group flow tests pass on both engines. No product code changed. No security claim.

# 2026-12-12 PHT — An address's request key changes with each ticket (ADR-0308)

- **Change:** when Core renews a published address's ticket it also makes a new request key; the previous key opens only requests on the previous ticket and is wiped when that ticket ends, so a key taken from the device opens at most about two weeks of requests, not the address's whole life. A pending request records the key it was sealed to and accepting binds that key. From note N7-1 of the AI crypto review (an AI review at the owner's direction, not an independent audit). No wire change.

# 2026-12-12 PHT — Group calls: devices accept and check the forwarding host's grant (ADR-0305)

- **Calls (off for users):** the device hosting a large call can hand each participant its own seat on the host's Home, sealed so only that participant can open it. A device accepts a seat only from someone in the call, checks that the Home address is a plain https address and that the seat list names it and the host correctly, and every device follows the same host. The web harness refuses the new request as engineering-only. No security claim.

# 2026-12-12 PHT — Room pages for topics, services and bridges (ADR-0303 slice 4)

- **Engineering only:** a Room's settings now show its topics, and the services and bridges it carries, read from the Room's own state, so another member's changes appear on every device. Topics can be created, resolved, reopened and archived where Core allows it. Release builds show nothing new. Report: [`docs/reports/2026-12-12-room-scope-pages.md`](docs/reports/2026-12-12-room-scope-pages.md).

# 2026-12-12 PHT — New groups start on the hybrid post-quantum profile 3 (ADR-0306 stage 2)

- **Profile 3** `OM-Group-HybridPQ-Draft-v1` is registered: MLS suite 0x0010 (X-Wing: ML-KEM-768 with X25519), group generation 2, at most 256 devices. Rooms are still hidden in signed releases (ADR-0301), so nobody gets this until Rooms ship.
- A new Room starts on profile 3. The invitation names the Room's profile (optional `GroupInviteBody` key 3) and each device makes its key for that profile; a classical Room stays classical.
- Admitting a new member past 256 devices is refused on every device; a member's own devices are never refused.
- No member can move a Room to other settings: a change to the Room's settings or a restart on another suite is refused by every device, so a profile-3 Room cannot be turned classical.
- Tests: profile-3 groups on the real engine, interop between OpenMLS' RustCrypto and libcrux providers in both directions, and both providers' X-Wing against the X-Wing draft's test vectors. Agreement between two providers of one library, not an independent implementation. No security claim.

# 2026-12-12 PHT — AI crypto review: summary of all nine areas

- **Report:** [`2026-12-12-ai-crypto-review-summary.md`](docs/reports/2026-12-12-ai-crypto-review-summary.md): the flaws found and fixed (one high, three medium, five low), the open recommendations in order and the accepted limits. An AI review at the owner's direction, not an independent audit.

# 2026-12-12 PHT — AI crypto review, area 9: the six newer scopes; a removed Publication key no longer posts

- **Fix (medium, not in releases):** a Publication control state that left a signing key out, instead of revoking it with its last valid sequence number, let that key keep posting by naming the older state. A successor must now keep every earlier key (`DroppedKey`), may not list a key twice, and must step its version by one (`BadVersion`). Test `pub_10_a_key_leaves_only_by_a_recorded_revocation`.
- **Report:** [`2026-12-12-ai-crypto-review-area-9-newer-scope-decoders.md`](docs/reports/2026-12-12-ai-crypto-review-area-9-newer-scope-decoders.md), an AI review at the owner's direction, not an independent audit. The shared strict decoder is sound; notes on first-seen service states, service thresholds and invisible characters in bridge display text.

# 2026-12-12 PHT — Group calls: a Home can forward a large call through its owner's Cloudflare Realtime app (ADR-0305)

- **Home:** makes forwarding rooms for the owner, lets each seat publish and receive streams through Cloudflare Realtime, names streams itself so Cloudflare never sees who is who, closes a seat that goes silent, and charges every received stream against the month's media budget, stopping all forwarding when the budget is spent (900 GB by default). It is off unless the owner adds a Realtime app to the Home's settings.
- **Tests:** the paths against a local stand-in for Cloudflare's API, and the per-minute charging, silence and budget rules with a fake clock. No Cloudflare account, app or key was created. No security claim.

# 2026-12-12 PHT — Room services and bridges: heads and records received in the Room (ADR-0303 slice 3)

- **Engineering only:** a Room now takes a service's or bridge's signed control head, and a service installation or bridge mapping, from its own encrypted messages. Each is trusted only if a known controller signed it and it fits the Room: rolled-back, forked and stranger-signed heads, and installations without their creator's signature, the right to install or a member admit, are refused with a reason on every device. Release builds refuse these with `not_in_this_build`. Report: [`docs/reports/2026-12-12-room-scope-receive.md`](docs/reports/2026-12-12-room-scope-receive.md).

# 2026-12-12 PHT — AI crypto review, area 8: release signing and delegation

- **Report:** [`2026-12-12-ai-crypto-review-area-8-release-signing.md`](docs/reports/2026-12-12-ai-crypto-review-area-8-release-signing.md), an AI review at the owner's direction, not an independent audit. No flaw in the verification code; nothing signed, built or released and no key touched. Recommended for the January renewal: make that delegation the post-quantum epoch (`pqRequired`), then require it in the next client build. Notes on the web origin's execution trust (accepted in the design) and one-step signed rollbacks.

# 2026-12-12 PHT — AI crypto review, area 7: finding people by name@domain

- **Report:** [`2026-12-12-ai-crypto-review-area-7-address-discovery.md`](docs/reports/2026-12-12-ai-crypto-review-area-7-address-discovery.md), an AI review at the owner's direction, not an independent audit. No security flaw found and no code changed. Recommended later: a fresh request key with each address ticket, so a stolen device cannot open past contact requests to a published address. Notes on first-lookup trust (accepted by ADR-0290), linkable addresses of one person, and the directory a hostile domain names.

# 2026-12-12 PHT — AI crypto review, area 6: groups (report)

- **Report:** [`2026-12-12-ai-crypto-review-area-6-groups.md`](docs/reports/2026-12-12-ai-crypto-review-area-6-groups.md), an AI review at the owner's direction, not an independent audit. One high finding, fixed in the commit before this one: a group change's MLS adds and removes were not compared with what it stated, so a member able to commit could plant a hidden reader. Notes: the post-quantum group stages need a second pass when they land, and one group-call test fails on OpenMLS.

# 2026-12-12 PHT — AI crypto review, area 6: a group change must move exactly the members it names

- **Fix (security):** a device now refuses another member's group Commit whose added or removed MLS members differ from the change it states. Before, only device additions and revoked-device removals were compared on receipt, so an authorized admin could pair a settings change with an MLS add of a device outside the member list (a hidden reader that stayed after the admin was removed), or a "remove Bob" with a Commit that left Bob's devices in the group. Admissions now add only the admitted account's proven devices, removals and leaves take out every device of that account and no other, and every other change adds and removes nothing. This enforces existing design (GROUP_CHAT_ARCHITECTURE.md, GROUP_COMMIT_AND_STATE_CONVERGENCE.md sections 1 and 4); an AI review at the owner's direction, not an independent audit.
- **Tests:** a forged admin Commit of each kind is refused (stand-in engine and OpenMLS), and the directory check is unit tested.

# 2026-12-12 PHT — Room-scope carriage wire frozen: kinds 19 and 20 (ADR-0307)

- **Wire:** two new Room event kinds carry a Room's service and bridge control heads and installation records as the exact bytes their controllers signed. Both are later-wave values that no release decoder accepts. 30 vectors; two codecs and two schema tools agree, and the product codec replays them. Nothing sends them yet. No security claim.

# 2026-12-12 PHT — Room topics and moderator removal travel in the Room (ADR-0303 slice 1)

- **Engineering only:** topics (create, rename, status, post in, move) and a moderator's removal of another member's message are sent as the Room's own encrypted messages and checked on every device against the sender's Room rights. Every device reaches the same topics; a member who grants itself rights in its own copy is ignored by the others. Each body is held to its frozen structure. Release builds refuse these with `not_in_this_build`. Report: [`docs/reports/2026-12-12-room-topics-carriage.md`](docs/reports/2026-12-12-room-topics-carriage.md).

# 2026-12-12 PHT — Group calls: the Home's forwarding messages are frozen (ADR-0305)

- **Wire:** the messages a Home exchanges for a forwarded call (making a room, adding, renewing, revoking or ending seats, opening a session, listing, receiving and closing streams) are frozen with 71 test vectors. Two schema tools agree on them, and the Home's TypeScript codec accepts and refuses each one as expected and reproduces every accepted message exactly. No Home answers these paths yet. No security claim.

# 2026-12-12 PHT — Group engine on OpenMLS 0.10.0-rc.2, first step of hybrid post-quantum groups (ADR-0306)

- The operator decided to ship hybrid post-quantum groups now on the draft MLS suite, with crypto agility for the move to the final code point (ADR-0306, departures named there).
- `om-core` pins `openmls =0.10.0-rc.2` with the draft PQ suites feature; the 0.9 engine's snapshots restore and keep working (`tests/groups_openmls_snapshot_compat.rs` with 0.9 fixtures). Leaves now list their own credential type, which 0.10 checks.

# 2026-12-12 PHT — Group calls: the forwarding grant format is frozen (ADR-0305)

- **Wire:** the sealed message that hands one participant access to a forwarded call (the host's Home, the room, that device's own seat and the seat list) is frozen with test vectors that two codecs and two schema tools agree on. Devices read it and set it aside until the forwarding paths are built. Nothing reaches people yet. No security claim.

# 2026-12-12 PHT — AI crypto review, area 5: sealed delivery and message requests

- **Report:** [`2026-12-12-ai-crypto-review-area-5-sealed-delivery.md`](docs/reports/2026-12-12-ai-crypto-review-area-5-sealed-delivery.md), an AI review at the owner's direction, not an independent audit. No security flaw found and no code changed; two notes.

# 2026-12-12 PHT — AI crypto review, area 4: backup, restore and recovery records

- **Report:** [`2026-12-12-ai-crypto-review-area-4-backup-and-recovery.md`](docs/reports/2026-12-12-ai-crypto-review-area-4-backup-and-recovery.md), an AI review at the owner's direction, not an independent audit. No security flaw found and no code changed. One availability finding (the recovery delay counts only the time each verifier has OM open) with a recommendation, and three notes.

# 2026-12-12 PHT — Group calls: how a forwarded call is shared (ADR-0305)

- **Design:** the host's device makes a forwarding room on its own Home and hands each participant its own access, sealed so only that device can open it. The Home and the forwarder see only numbered seats, never who is in the call, and media stays end-to-end encrypted. The Home charges its spending meter when someone receives a stream and stops at the month's budget. Formats are frozen with test vectors next. Nothing reaches people yet.

# 2026-12-12 PHT — Group calls: Cloudflare Realtime by default for larger calls, inside the free allowance (ADR-0304)

- **Owner decision:** calls that outgrow direct connections will use Cloudflare Realtime through a participant's own Home, on their own Cloudflare account, the way the relay already works. OM stops forwarding itself at 900 GB a month (below Cloudflare's free 1,000 GB, which TURN shares), because Cloudflare documents no spending cap. Each owner can instead allow paid use up to a monthly limit they set. Self-hosted LiveKit stays for advanced owners and organisations.
- **Not yet built:** the message shapes, the Cloudflare adapter (tested against a local stand-in), the setting and the usage display. No Cloudflare account, app or key was created.

# 2026-12-12 PHT — Group calls: sealed connection details between two devices, frozen (ADR-0300)

- **Wire:** a new group-call signal carries one device's offer, answer or network update for one other device in the call, sealed so only that device can open it; other Room members never see either device's addresses. Format, registered fields and one new label frozen, with test vectors two codecs and two schema tools agree on.
- **Core:** seals and opens these, refuses offers in the wrong direction and ones not addressed to this device, and hands opened ones to the app only through the binary export. Still behind the test-only switch.
- **Tests:** Room test (only the recipient opens, the answer comes back), call-state test, known answers from an independent Python implementation. No security claim.

# 2026-12-12 PHT — Design: Room-scope data travels in the Room (ADR-0303)

- **Decision:** topics, moderation, Room services and bridges get their state only from the Room's own encrypted messages and membership commits, checked against the sender's rights at that moment. Topics and redaction use bodies already frozen; service and bridge control heads and installation records get two new event kinds, frozen with vectors before any code sends them. Engineering only; no security claim.

# 2026-12-12 PHT — Plugins acting as their own service: the registry is reachable from the app (ADR-0287)

- **Engineering only:** the `local_component` registry (create with its notice that cannot be hidden, revoke from any device, restore from stored state) is now a Core command and a TypeScript binding. The Settings section waits for the vault signer and the plugin's own service state. Core and module tests pass.

# 2026-12-12 PHT — Device link: copied chats sealed to the new device (ADR-0302, AI review F3-1)

- **Fix:** what the existing device sends after you approve a new device (the older chats, the conversations handed over and the account's device list) is now sealed under a key that also needs fresh one-time X25519 and ML-KEM-768 keys of the new device. Before, anyone who saw the link code during its five minutes could read it. The link format and the comparison code are unchanged.
- **Both devices need this build to link:** a newer device drops an older device's request and refuses an older device's approval.
- **Tests:** an onlooker who derives every key from the link opens none of the response messages, while the link still completes; an old-form request and approval are refused; the response key matches an independent Python construction. No security claim.

# 2026-12-12 PHT — Release 0.2.0 prepared: Rooms kept out of signed releases (ADR-0301), one-command sign and stage

- `apps/web` version 0.2.0. Release notes in plain words: [`docs/releases/om-web-0.2.0.md`](docs/releases/om-web-0.2.0.md).
- A signed release build offers no way into Rooms until `ROOMS_IN_RELEASE` is set (`apps/web/src/core/roomsRelease.ts`); every other build keeps them (ADR-0301, enforcing ADR-0177 point 2).
- [`deploy/release-sign-and-stage.sh`](deploy/release-sign-and-stage.sh): from the vault machine, builds the frozen commit in a fresh worktree, signs it with the online key, records the digest-log line, stages the website preview branch and asks before going live.

# 2026-12-12 PHT — Group calls, Core part 2: signalling state (ADR-0293)

# 2026-12-12 PHT — Engineering module carries the group engine (ADR-0299, amended)

- **Engineering only:** `build:wasm:scope` now also builds in the group engine, so the engineering build can open Rooms without switching modules. Release modules unchanged. Scope and Core-wasm tests pass on the new module.

# 2026-12-12 PHT — Group calls, app wiring behind a test-only switch; media routes decided (ADR-0300)

- **Decision:** small group calls (up to 4 devices) will use direct connections, relay-only toward people who are not contacts, with connection details sealed to the one device they are for; larger calls will use a self-hosted LiveKit server reached through the person's Home, which forwards encrypted media and never gets a key. No paid service or account is set up; a real server is the owner's call. ADR-0300.
- **App wiring:** Core's `init` takes `groupCalls`; join, leave and the call tick are group intents; a Room's calls can be read; key changes reach the page only through a binary export, never the JSON channel. The web flag `VITE_OM_GROUP_CALLS` turns it on in dev and test builds and a production build refuses it, so nothing reaches people.
- **Tests:** a bridge test (off by default, typed refusals when on) and a key-record parser test. No security claim.

# 2026-12-12 PHT — Engineering build: Settings > Import and export over the history host

- **Engineering build only:** the engineering entry also composes history import and export over this identity's own chats, with the browser's file picker and download, at Settings > Import and export. Tests for the file host and for the page appearing only with its service. Release build unchanged.

# 2026-12-12 PHT — Engineering build: the real app over the engineering Core, with Settings > Plugins (ADR-0299)

- **Engineering build only:** `build:engineering` / `dev:engineering` (`VITE_OM_SCOPE_ENGINES=1`, dev bundles only) run the full app over the digest-checked engineering Core module with the in-page loopback provider, and compose the scoped services for each identity. First page: Settings > Plugins over the real plugin host and a sample from the frozen corpus.
- **Release unchanged:** the plain production build still passes the scope release guard; the flag without the dev switch refuses to build.

# 2026-12-12 PHT — AI crypto review, area 3: device linking

- **Fix (F3-2):** a device-link notice is now refused when its signer is quarantined in the state it names, as ADR-0192 section 7 says. Before, only the new device checked this; the other devices checked only that the signer was a control device.
- **Open (F3-1, medium):** anyone who sees the link code during the five minutes can read what the existing device sends the new one, including the older chats. A fix that encrypts these to fresh keys of the new device is planned next.
- **Report:** [`2026-12-12-ai-crypto-review-area-3-device-linking.md`](docs/reports/2026-12-12-ai-crypto-review-area-3-device-linking.md) (AI review at the owner's direction; not an independent audit).

# 2026-12-12 PHT — Group calls, Core part 3: calls carried in Rooms, switched off (ADR-0293)

- **Core:** a Room now carries group-call signals as MLS application messages and hands them to the call state; joining, starting (needs `room.start_call`) and leaving are Room intents, and a Room Commit moves every call to a new key generation and takes removed devices out. Media keys reach the host once each through `Engine::group_call_keys`. This device's join number and seq per call persist, so a restart cannot reuse a key id.
- **Switch:** group calls are off by default and no host command turns them on, so nothing reaches people until the feature is complete. While off, a Room drops call signals and refuses the call intents.
- **Fix found by testing:** the member whose Commit removed someone merged it after the others had already rekeyed, so it could not open their new keys. Members now resend their newest key message once the committer catches up. ADR-0293 has build notes for this and the other choices.
- **Tests:** five Room tests with the test engine: off by default, three members who join open each other's keys while one who does not opens none, a leaver gets no later key, unknown calls and calls this device does not know, and a Room removal. No security claim.

# 2026-12-12 PHT — AI crypto review, area 2: session reset and the 1:1 floor

- **Fix (F2-1):** the 1:1 downgrade floor is now checked for a relationship still being set up, so a floor restored from a backup holds when the same contact is met again by invitation (ADR-0289 item 5). Latent today: only one 1:1 profile exists.
- **Fix (F2-2):** a late copy of a message already decrypted is now recognised as old and dropped quietly. Before, it was reported as lost, so the sender dropped a working session and spent a one-time prekey; a Home could repeat that at will.
- **Report:** [`2026-12-12-ai-crypto-review-area-2-session-reset-and-floor.md`](docs/reports/2026-12-12-ai-crypto-review-area-2-session-reset-and-floor.md) (AI review at the owner's direction; not an independent audit).

# 2026-12-12 PHT — Plugins: the dev harness shows plugin settings over the real Core

- **Dev harness only:** `?plugins=real` runs the plugin settings screen over the engineering Core module and the frozen plugin corpus, with site isolation off (one site) and a dev button that offers release 2. A loader test covers install, the held-off content permission and the update. Never in a release build.

# 2026-12-12 PHT — Plugins: the settings screen's host runs on Core (ADR-0298)

- **Core:** the engineering module's `plugins_do` describes a plugin control state (each release's sequence, label, requested capabilities, ceiling and revocation) without accepting it, and `chain.view` returns the same facts for the accepted head.
- **Host:** `createPluginsService` (engineering scope host) reviews, installs, follows a publisher's newer releases, updates within the old ceiling, revokes grants and removes, all through Core's control chain. Content capabilities stay off without site isolation. Sends, plugin UI and grant reviews are refused until the frame runtime exists.
- **Evidence:** host tests over the real module and the frozen ADR-0266 corpus. Engineering only; off in every release.

# 2026-12-12 PHT — Services: tool calls per invocation and outputs per root are bounded (ADR-0297)

- **Core:** one service invocation makes at most 8 tool requests, refused ones included. Under one root invocation a service posts at most 3 outputs and never the same one twice; a `local_component` event is checked before it is signed.
- **Evidence:** the V-011 loop cases `loop_repeated_output` and `loop_send_budget` now replay against product code. Report: `docs/reports/2026-12-12-services-call-and-output-bounds.md`.

# 2026-12-12 PHT — Group calls, Core part 2: signalling state (ADR-0293)

- **Core:** `calls/group_wire.rs` encodes and decodes `participant_update` and `key_epoch` (CallSignal kinds 7 and 8) with the per-kind presence rules, and agrees with every frozen vector. `calls/group_call.rs` is one Room member's view of a call: join and rejoin with a higher join number and a fresh join key, leave with every key wiped, a new generation on every join, leave, Room removal and MLS epoch change, `key_epoch` split by 24 wraps and by the 32,768-byte limit, held for five seconds when it names a join not yet seen, dropped when it names a departed participation, a stale generation, a replay or the wrong epoch. The pairwise channel opens from the first `enc` even when that generation is held or dropped, so a later generation still opens. Not yet wired into Room message handling; that is the next slice.
- **Tests:** three-device calls where each device opens the others' current keys and a non-joined member opens none, leave then rejoin, epoch change, hold then accept, hold expiry, a leave racing a key round, and a 30-device call split over several messages. No security claim.

# 2026-12-12 PHT — AI crypto review, area 1 follow-ups (ADR-0296)

- **Crypto:** a full skipped-message-key store now drops old keys instead of refusing later out-of-order messages; X25519 refuses low-order peer keys in PQXDH and the ratchet; a one-to-one call signal's AEAD context now binds the envelope sender and K10 prefix (ADR-0296, `OM-CALL-SIGNAL-CTX-v2`; calls were in no release). Findings F1-2 to F1-4 of the AI review done at the owner's direction. No security claim.

# 2026-12-12 PHT — Report beside Block; blocking a pending request works (ADR-0295)

- **Fix:** Block on a message request returned "not found" in Core, because a pending sender has no contact record yet. Core now drops the request and remembers the requester's intro key, so they can't ask again at a reusable address.
- **Report:** beside Block on a message request. It asks once, blocks, then links the private report form; OM fills in nothing from the chat. A contact's details link the same form without blocking, since an established contact can't be unblocked yet.

# 2026-12-12 PHT — Group calls, Core part 1: the key schedule (ADR-0293)

- **Core:** `calls/group_keys.rs` implements ADR-0293's key handling as pure functions and small state types: the per-participation hybrid join key, the per-pair one-way chain (forward only, older links wiped), per-generation sender keys wrapped for each recipient under a fresh salt, the participant-set digest, the SFrame key id and base key, the receiver's "only a higher generation" rule with a two-second grace for the previous key, the `key_epoch` membership rules and the hold-or-drop check for joins not yet seen. Nothing sends yet; signalling is the next slice.
- **Fix:** since the wire freeze the registry accepts CallSignal keys 10 to 15, so the one-to-one decoder now refuses them itself (and kinds 7 and 8), as call.cddl requires; a test covers each key.
- **Evidence:** a second implementation in Python, written from the registry text and RFC 9180, produces known answers (`verification/vectors/call-group-keys-kat.json`) that the Rust tests match byte for byte; `call-wire/run.sh` checks them. No security claim.

# 2026-12-12 PHT — Delete this identity, screen (ADR-0294)

- Settings now has "Delete this identity". The page says plainly that it can't be undone, even with the recovery key, asks the person to tick that they understand, then Core signs the closing and tells every contact. The app then retires the identity's queues at its Home and wipes it from this browser, and starts again from the identities that are left.
- Core's devices view now carries the account id and whether this device may close the identity alone; an account controlled by more than one device shows why it can't be deleted yet.

# 2026-12-12 PHT — Group-call signals frozen: CallSignal kinds 7 and 8 (ADR-0293 wire freeze)

- **Spec:** `participant_update` (kind 7) and `key_epoch` (kind 8) now have frozen bodies: CallSignal keys 10 to 15, three new structs (CallKeyEpoch, CallMember, CallWrap), the `call_participation` enum and seven W2 labels for the join-key digest, pairwise HPKE, chain, wrap, participant-set digest and key id. Both kinds travel only as Room MLS application messages; a one-to-one receiver refuses them.
- **Evidence:** 165 call-signal vectors (67 accepted, 98 refused) on which the Rust and Node strict codecs and the Rust and Ruby CDDL tools agree, replayed through the product codec. A `key_epoch` holds at most 24 wraps, so a message with OM-Crypto-v1 encapsulations stays under 32,768 bytes; ADR-0293 records this and the final label names. No sending code yet. No security claim.

# 2026-12-12 PHT — Delete this identity, Core part (ADR-0294)

- **Core:** new `CloseIdentity` intent (destructive, Core-issued confirmation bound to the account id). It signs an `AccountRetirement` with reason `user_closed` when this device alone holds the vote, tells every contact in the account update, closes the person's other devices, revokes open invitations and published addresses at the Home, and refuses every intent after. Accounts with more than one controller get `unsupported` until signatures can be collected.
- **Contacts:** a retirement that verifies against the pinned head drops the contact's delivery routes; the conversation summary carries `closed` and nothing more can be sent. History stays.
- **Hosts:** `ClosedIdentityQueues` (wasm command `closed_identity_queues`) lists the Home queues to retire before the device is wiped. The screen and the wipe follow in the next change.
- **ADR-0294** records the design; the store checklist's identity-deletion gap closes once the screen ships.

# 2026-12-12 PHT — ADR-0293: the group-call key channel, reviewed by AI at the owner's direction

- **ADR-0293 (delegated):** how each sending device's SFrame key reaches the other joined devices in a group call: a fresh hybrid (MLKEM768-X25519) HPKE join key per participation, announced over the Room's MLS, a per-pair one-way key chain, and per-generation sender keys wrapped for each joined device. The review the earlier ADRs asked for was done by AI at the owner's direction, not by an independent human, and is recorded as a departure. It found twelve problems in the first draft and fixes each: wrap keys that a crash could reuse, no forward secrecy inside a call, messages over the 64 KiB limit in large calls, keys lost or sent to a removed device across an MLS epoch change, key ids that could be ground to stop a call, and others. No code yet; the next step freezes CallSignal kinds 7 and 8. No security claim.

# 2026-12-12 PHT — Services: injection corpus replayed against product code; fetches and proposals scoped (ADR-0291); fuzz budget (ADR-0292)

- **Evidence:** `crates/om-core/tests/service_injection_corpus.rs` replays the 43 non-loop V-011 injection cases through the product broker with a stub model that obeys every directive. All pass.
- **Core (ADR-0291):** the replay found that a service granted the network tool could fetch any URL, and a Room proposal named no Room. A fetch now names its URL and reaches only an `https` host the installation lists, with no userinfo or port; a proposal names its Room and lands only in a scoped Room.
- **ADR-0292:** the six scopes' decoders get the ADR-0251 fuzz budget, 24 CPU-hours per target per release candidate with libFuzzer and AFL++. Report: `docs/reports/2026-12-12-services-injection-replay.md`.

# 2026-12-12 PHT — discovery by name@domain is on by default; ADR-0290 operator decision

- **Web:** Find by address and Your address show by default in the new-chat sheet; a build made with `VITE_OM_DISCOVERY=0` leaves them out. The empty first screen now offers Find by address under the invite choices, so a new person can reach someone without first swapping a link.
- **ADR-0290:** records the operator's decision of 2026-12-12 to release discovery by address. It lifts the ADR's own engineering-only gate; the independent privacy review stays wanted, and a signed release is still the operator's step.

# 2026-12-12 PHT — Legal and store release gates PR-002 to PR-004: drafts for counsel and a store checklist

- **PR-002 (patent terms):** [`PROTOCOL_PATENT_COMMITMENT_DRAFT.md`](docs/process/PROTOCOL_PATENT_COMMITMENT_DRAFT.md) gives counsel the choice of existing instruments (OWF CLA 1.0, W3C-style commitment) and a fallback OM text (disclosure, royalty-free license or non-assert for necessary claims, defensive suspension), plus mixed-license packaging guidance. Not in force. CONTRIBUTING now says normative protocol contributions are not invited during the beta, so the gate does not bind.
- **PR-003 (name and compatibility):** [`TRADEMARK_AND_COMPATIBILITY_POLICY_DRAFT.md`](docs/process/TRADEMARK_AND_COMPATIBILITY_POLICY_DRAFT.md): truthful "OM-compatible" is always allowed, forks use their own name, "official" means verifiable against the release roots, no certification program. Not in force; no trademark is claimed.
- **PR-004 (stores):** [`STORE_DISTRIBUTION_READINESS.md`](docs/process/STORE_DISTRIBUTION_READINESS.md) maps store requirements to what OM has. Two gaps agents can build without any listing: deleting an identity (not only the local profile) and a Report button beside Block.
- All three gates stay `open`: each needs counsel or an operator decision to close.

# 2026-12-11 PHT — Fuzz harness for the six scopes, and decoders that keep their schema loaded

- **Evidence:** `verification/prototypes/scope-fuzz` fuzzes the services, bridges, plugins, spaces and LAN decoders, the plugin confirmation and `local_component` state machines, the archive reader and the Matrix parsers (9 targets, 1334 seeds). A 90 s run per target under AddressSanitizer found no crash. `crates/om-core/tests/scope_fuzz.rs` replays the seeds in `make core-check`; `run_fuzz.py --suite scope` runs it on a budget.
- **Core:** the scope decoders rebuilt their schema registry from JSON on every body. They now use `Registry::w1/w3/w4()`, built once per process. Report: `docs/reports/2026-12-11-scope-fuzz-harness.md`.

# 2026-12-11 PHT — discovery by name@domain address (engineering only); ADR-0290

- **Core:** `om_core::discovery` checks an address as typed (NFKC, lowercase, UTS #39 highly restrictive, 1 to 32 characters, ASCII domain) and derives its `alias_id` under the new label `OM-ALIAS-ID-HASH-v1`. Publishing an address makes a reusable invite with its own intro key, at most 4 per profile; its ticket allows 16 uses over 14 days and rotates near expiry or when used up, while the previous one is still accepted. A lookup reads the domain's `/.well-known/om` document (8 KiB, 256 names at most) and the descriptor it names, and shows a look-alike warning (UTS #39 skeleton) and a key-changed warning against the first key seen. A lookup runs only when the person presses Look up, and its result is kept one hour, at most 8. Nothing reaches the person found until a request is sent.
- **Home:** the Cloudflare Home serves `/.well-known/om` naming itself as the directory for addresses at its own host; `OM_DISCOVERY=0` turns it off.
- **Clients:** wasm intents and views, the provider's well-known fetch, the action registry's four address actions, and the new-chat sheet's "Find by address" and "My address", only in builds made with `VITE_OM_DISCOVERY=1`. Off in every release.
- **ADR-0290 (delegated):** records the address form, the document format, the limits and the warnings. Its release gate (an independent privacy review of lookups and the well-known document) stays open. Discovery by phone number or a central username is still refused.

# 2026-12-11 PHT — The 1:1 downgrade floor travels in the history backup (ADR-0289)

- **Backup:** each chat may carry key 7, its contact devices' 1:1 floor, in a new body version 3. Only floors above generation 1 are written, so every backup today is byte for byte what it was. Readers accept versions 1 to 3; a malformed floor fails the whole body. A restore only raises floors: in the restored chat, and in a chat already live on the device (nothing else of it changes).
- **Floor check:** the floor for a contact device now also counts a restored chat with the same account, so a relationship started again by invitation keeps it (ADR-0120 rule 2).
- **Fix:** a reset of reason 4 (below the floor) no longer gets an answer. The answer went on a session the reporter refuses, was reported again, and looped; the new test found it. The named messages still end as not delivered.

# 2026-12-11 PHT — Group wire evidence passes again, with both CDDL tools

- **V-004 group wire check:** it had been failing on main since ADR-0262 and ADR-0194. The two test codecs now hold back a field marked with a later wave (ConversationEvent keys 13 and 14 are W4), as om-codec already does, so the frozen W0 corpus replays unchanged. The additivity check reads domain-separation labels by name, not by position, accepts a reserved key that a later wave assigned, a note that only gains text, and the promotion of a reserved or documented label to frozen. The Ruby CDDL tool now validates in batches of 8 files, because one process validating 72 files ran out of 16 GB. V-004 and the group transport check both pass in full, CDDL tools included.

# 2026-12-11 PHT — typing hints on the open direct channel (engineering only); ADR-0288

- **Core:** `om_core::typing` holds the two per-profile switches (send, show; both off, device-local, never synced) and the ADR-0235 timing (start at most every 4 s, shown 8 s on the receiver's own clock). `typing_allowed` lets a hint through only for an active, unblocked 1:1 relationship with a pair-seeded direct channel at a level that allows that channel. Under Maximum Privacy, turning a direction on is first refused with a Core-minted single-use ticket bound to that change (five minutes), as UI-11 does for destructive intents. Nothing opens a connection, reaches a Home, is stored or becomes an event.
- **Wire:** `lan-typing` (`{0:1,1:9,16:1|2}`, `a3000101091001` / `a3000101091002`) in `lan.cddl`; registered as its own `LanTypingFrameV1` so `LanFrameV1` and its frozen vectors are unchanged. TYPE-01 vectors in the Rust codec and the Python prototype (30 accepted, 210 refused).
- **Clients:** wasm commands `typing_prefs`, `typing_prefs_set`, `typing_do`; `lanTyping` and the direct channel's `onTyping`; the engineering host's typing service; the contact sheet's two switches with the Maximum confirm step, and the "is typing" line in the open conversation only. Behind the `local_delivery` engineering flag, off in every release.
- **ADR-0288 (delegated):** records the choices ADR-0235 left open. Its release gate (independent metadata ruling, TYPE-04 packet evidence) stays open.
# 2026-12-11 PHT — Plugins slice 5: confirmations bound to the exact action, `local_component` services (ADR-0287)

- **Core:** a plugin's account action (send or reaction) needs a confirmation that the host's own prompt recorded for exactly that destination and content; the host recomputes the ADR-0266 rule 8 binding before it acts and uses it once. A bare boolean is no longer accepted.
- **Core (`scope-engines`):** `plugin_component` lets a plugin act as its own ServicePrincipal: created only from a control device with a notice that cannot be hidden, revoked from any device, signs only events the receivers' own authorship rule accepts, through a vault signer the plugin cannot reach.
- **Web:** `confirm` and `perform` replace `sendMessage` in the engine and the plugin-frame broker. Report: `docs/reports/2026-12-11-plugins-slice5.md`.

# 2026-12-11 PHT — ADR-0286: the group migration record, and its checks in Core

- **ADR-0286 (delegated):** a group moves to a new crypto profile by an RFC 9420 ReInit, never by the prototype's `reboot`. The coordinator signs a `GroupMigration` record (object type 69, W1, labels `OM-GROUP-MIGRATION-SIG-v1` and `OM-GROUP-MIGRATION-HASH-v1`) that names the parent, the old and new MLS group, the source and target profile and the pinned suite. Each Commit carries a binding of the new `binding_kind` 4, which leaves the group's control state unchanged and sorts as coordinator-sequenced. The profile and floor live in the new critical GroupContext extension `om.group_profile` (`0xF04E`). Devices without a KeyPackage for the new suite can be set aside in the signed record after a readiness wait and re-added later; setting aside never helps a group fit the size limit. Three frame kinds (migration, per-recipient Welcome with the tree carried separately, in-band readiness) are reserved. CryptoProfile 2, `OM-Group-Classical-v1`, names the profile every v1 group already runs.
- **Core:** `groups/migration.rs` decodes, signs and verifies the record, reads the extension, and refuses a downgrade, a lateral move between healthy profiles, a suite the registry does not pin, a stale or replayed parent, a set-aside of the committer or of a non-member, and a group over the target's size limit. `validate_binding` gains the kind-4 rules, and the intent journal refuses a migration binding. The profile table gains profile 2.
- **Not yet:** sending a migration, the join check and the frames wait for the move to OpenMLS 0.10.0 final. No group moves until the ADR-0107 triggers hold (final code point, a second implementation, independent review).

# 2026-12-11 PHT — ADR-0285 built: session reset, re-send and the 1:1 floor in Core

- **Core:** a device that cannot decrypt a message from a contact's known device now sends a signed `SessionReset` instead of dropping it. The sender re-sends the named messages, on the current session when it still works or on a fresh one it starts with the reset's key-fetch capability, and answers with what it re-sent and what it could not. A session is replaced only while a reset to that device is unanswered, and a new session from a device below its recorded floor (the higher of the device's last generation and the conversation's minimum profile) is refused and answered with a reset. Kept copies live 14 days and are capped; the linked-device roster strips them but keeps the floor.
- **What the person sees:** "A message from this contact couldn't be decrypted, so OM asked for it again." while a re-send is pending, and a new calm notice, `message_not_recovered`, when a message could not be sent again. Nothing is lost silently.
- **Tests:** `crates/om-core/tests/session_reset.rs` covers a reinstall that wipes sessions and a restored, rolled-back session; both recover and both directions keep working. Unit tests check that the largest reset fits its 4092-byte limit and verifies, and that only session failures are reported. The full Core suite passes.
- **Not yet:** the floor is not in a backup, because OMB-1 restores no relationship; report section 10 says so.

# 2026-12-11 PHT — ADR-0285: authenticated session reset and re-send for 1:1 sessions

- **ADR-0285 (delegated):** a device that cannot decrypt a contact's message no longer drops it silently. It sends one signed `SessionReset` (object type 68, W1, label `OM-SESSION-RESET-SIG-v1`) naming the undecryptable envelopes, and the sender re-sends those messages on a fresh session it starts, at most twice per copy, or marks them not delivered. The reset carries a key-fetch capability so the sender can start that session, a session is replaced only in answer to a reset, and a per-device floor refuses a lower 1:1 profile (ADR-0120 K3). The person sees one line while the message is asked for again. Wire: `spec/cddl/session-reset.cddl` and the three registries; the Core build follows.
# 2026-12-11 PHT — Scoped engineering re-review: Room retirement, attempt identity, invocation expiry (ADR-0283)

- **Re-review** `docs/reports/2026-12-11-scoped-engineering-rereview.md`: all 22 findings of the 2026-11-27 review are addressed; five new findings fixed here.
- **Core:** service Rooms now keep every removed installation instance and every voided review target, like bridge Rooms, and save both in the snapshot. Bridge and service Rooms refuse a new offer or admission at the 256-entry bound instead of becoming unsaveable (`room_full` is new).
- **Host:** each attempt gets its own operation ID (random nonce, reused by every retry of that attempt), so an earlier refusal is not replayed to a later attempt. A pending invocation settles as `Rejected(expired)` when its review expires and no longer blocks the Room.
- **Verification:** `make core-check` now runs clippy and tests with `scope-engines`; before, the scoped Rust tests never ran in `make verify`. The cross-wave feasibility check placed its hypothetical group kinds on numbers 15 to 18, which ADR-0207 has since registered; it now takes the next unregistered numbers and passes again.
- **Checks that were failing on main now pass:** the web lint (62 errors, mostly unchecked `!` assertions and untyped engine answers in tests), the plugin-frame budget test (it used `node:test`, so vitest found no suite), the continuity manifest (two normative docs were missing from it), and the registry immutability check (it read a reserved struct key that its own field later filled, as ADR-0119 allows, as a removal; a key filled under another name still fails). `pnpm` checks need Node 24 as `package.json` says; on Node 22 the release ML-DSA co-signing tests fail.

# 2026-12-11 PHT — crypto agility plan: where each item stands

- **Report:** section 10 of `docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md` records the plan's status. The per-peer 1:1 floor waits for the first restore that keeps relationships or for OM-Crypto-v2; the authenticated reset of ADR-0120 K4, which K3's reject needs, has no wire object and is not built, so it is raised as a design question. The relay release already requires the ML-DSA-65 co-signature through the shared delegation, so plan item 7 needs no work. ADR-0175's object type 32 for the migration transition is taken by `GroupRouteRecord`. No code changed.

# 2026-12-11 PHT — ADR-0284: the first post-quantum group profile is limited to 256 members

- **ADR-0284 (delegated):** the size limit that ADR-0281 rule 3 left to the bandwidth review is 256 MLS leaves. New members are refused above it while a group is on the profile; a current member's new device is never refused; a classical group moves to the profile only at or under 256 leaves, and a larger one stays classical and labeled so. The check is written with the profile entry, which still waits for the final code point and interop. No registry, wire or product code changed.

# 2026-12-11 PHT — the last five comments that named the build machine

- **Docs and comments:** the plugin-frame README, the plugins runtime spike README, two LAN browser test comments and the core Wasm size-budget note say "the build host" instead of the build machine's name. The spike's results heading and its anchor change together with the one link to it. No code or measurement changed; Git history keeps the old text.

# 2026-12-11 PHT — post-quantum group bandwidth review (ADR-0107 trigger 3) and a ReInit probe

- **Measurement:** `verification/prototypes/pq-group-bandwidth/` runs OpenMLS 0.10.0-rc.2 with OM's real group credential on suites 0x0001, 0x0010 and 0x0020 for 2 to 1000 members (59 checks pass; results in `verification/results/pq-group-bandwidth-latest.json`). For 0x0010 a joiner downloads about 60% more than today and a typical commit grows from about 5 KB to 20 to 30 KB; the worst commit reaches 1.2 MB at 1000 members. 0x0020 adds about 2.4 KB of signature to every message.
- **Review:** `docs/reports/2026-12-11-pq-group-bandwidth-review.md` proposes a 256-member limit for the first post-quantum group profile and drafts its registry entry (not registered: ADR-0281 rule 3 still waits for the final code point and interop).
- **ReInit:** OpenMLS 0.10 implements RFC 9420 ReInit. The probe moves a classical group into 0x0010 with OM's credential, carrying a stand-in for OM's migration binding in the ReInit proposal; into a suite that changes the leaf signature, OM must check members by DeviceID and attestation itself. No ADR, registry or product code changed; the product stays on OpenMLS 0.9.0 (ADR-0187).

# 2026-12-11 PHT — personal paths, host names and the Home's account address leave the public tree

- **Docs and comments:** older reports, the rollout kit, test comments and two verification results use `$OM`, "the build host" and `om-home-lonunjie.<account>.workers.dev` instead of a personal home path, the build machine's name and the account subdomain. Git history keeps the old text.
- **Live e2e:** `build-live-relay.mjs` and `live-relay.spec.ts` no longer default to the operator's Home address; `pnpm --filter @om/web e2e:live` now needs `OM_LIVE_RELAY_URL` (the build stops with a message, the spec skips). Hermetic tests are unchanged.

# 2026-12-11 PHT — public ceremony docs keep to the design; the operator's runbook moves to the private control plane

- **Docs:** `docs/reports/2026-12-11-release-delegation-renewal-2027-01.md` now gives the finding, decisions, tooling and an outline of the ceremony; the operator's exact commands and the guided helper live in the private control-plane repo. `deploy/KEY-CEREMONY.md`, `deploy/KEY-CEREMONY-PQ.md` and `deploy/CUTOVER.md` use `$OM` for the checkout instead of a personal path, and no longer name the vault server or the agents' account address; ADR-0182 drops the account address from one parenthesis (no change to the decision). No code or delegation changed.

# 2026-12-11 PHT — release delegation renewal prepared (online-key rotation + PQ epoch in one ceremony)

- **Finding:** the online key `om-release-2026-10-28` expires with delegation v1 (2027-01-26T14:54:37Z) and `draft --prev` keeps key windows, so a plain renewal would still stop updates. The renewal must rotate the online key.
- **Tooling:** `root-ceremony.mjs gen-online --key-id om-release-YYYY-MM-DD` creates a new online key straight into the agents' vault (own item, hidden dated field, read back and checked, prints only the public key); `release.mjs --sign-from-vault` picks the newest non-revoked key valid now and reads it from that key's item. 11 tests in `apps/web/build/online-rotation.test.ts`.
- **Decisions (delegated):** PQ epoch now (after the A3 paper backup); no online-key PQ co-signature yet; one delegation v2 adds the new key, revokes the old one, sets `pqRequired`, +90 days; sign by 2027-01-19.
- **Docs:** report `docs/reports/2026-12-11-release-delegation-renewal-2027-01.md` with the operator's exact steps; `deploy/KEY-CEREMONY.md` steps 8 and 9 and quick reference, `KEY-CEREMONY-PQ.md`, `deploy/README.md` and `deploy/CUTOVER.md` updated. No delegation was signed or changed.

# 2026-12-11 PHT — crypto profile selection in Core; ADR-0281 (first PQ group suite), ADR-0282 (OM-Crypto-v2 timing)

- **Core:** `om_core::crypto::profile` mirrors the frozen profile registry and implements the agility rules that were designed but not coded: ADR-0165 selection (mutual intersection, floor, highest generation, deprecated avoided, smallest id), per-conversation-type generations, the test range and forbidden profiles never usable, the ADR-0120 K3 floor after restore, the floor after a SecurityAdvisory, and the migration check of ADR-0281 rule 4. A test reads `spec/registries/om-crypto-profiles.json` so the table cannot drift. `control.rs` asks the table for the ACS minimum profile's generation instead of hard-coding v1. Nothing on the wire changes; only OM-Crypto-v1 is usable.
- **ADR-0281 (delegated by the operator):** the first hybrid PQ group profile is the MLS suite MLKEM768X25519_AES128GCM_SHA256_Ed25519 under its final IANA code point, with OM's composite commit binding kept; draft code points only under the test range; a group may move to a replacement profile of the same generation only away from a deprecated or forbidden one (closes G-V19-8); the classical group entry is allocated with the migration wire.
- **ADR-0282 (delegated):** order is release-root PQ epoch, then the PQ group profile, then OM-Crypto-v2; v2 (one-to-one generation 2: SPQR/ML-KEM Braid, PQ party authentication from a published construction) ships only after v1's independent human review and PR-002..PR-004 close. No claim changes.

# 2026-12-11 PHT — README rewritten; crypto agility and post-quantum readiness report

- **README:** rewritten for people new to OM: what it is, how to try the beta, what is built and what is not, how it protects messages (one-to-one hybrid post-quantum; groups classical, ADR-0107; no independent audit), how to build and contribute.
- **Report** `docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md`: algorithm inventory, the December 2026 NSA/NIST statements and lattice papers (confirmed vs not), where OM rests on one family of mathematics alone, the gap between the agility design (ADR-0011/0120/0165) and the code, how close the ADR-0107 group triggers are with a first bandwidth estimate, a ranked plan and six operator questions. No code, profile or ADR changed.

# 2026-11-03 PHT — per-user relay deploy template (ADR-0186 decision 5)

- **Template, verifier, signed relay release** in `infra/cloudflare-home/release/`: the audited Worker + SQLite Durable Objects as one `no_bundle` file, `OM_ADMISSION` as the template's only prompt, a verifier that runs before every build and deploy (same pinned root, delegation and ML-DSA-65 co-signature as the web release; manifest `om.relay-release/1`, `release.lock` pin and floor, provenance, strict configuration check), a builder (`build.mjs`, `--compare` rebuild). Tested in workerd with throwaway keys; the whole Home suite also passes on the released bytes. Nothing deployed.
- Deviations D14 to D18 (relay status report); report `docs/reports/2026-11-03-relay-deploy-template.md`. Published as `lonunjie/om-relay` (0.1.0); the Worker now fails closed on a missing or unusable admission value (D17); the Deploy-to-Cloudflare button and `release/` left the site repository.

# 2026-11-03 PHT — ADR-0185: Home wake channel (`om.relay.wake.v1`); ADR-0186: every person runs their own relay

- **ADR-0186 (operator decision, 2026-11-03):** every person sets up their own relay in onboarding (Cloudflare first, named; R2 opt-in later); no built-in default relay; the deploy button leaves the website repository for onboarding.
- **Home (deployed 2026-11-03 to `om-home-lonunjie`):** the reference Home's queue object accepts a hibernating WebSocket per connected client and sends it the new sequence number when an item is stored. Optional feature, advertised in capabilities, `OM_WAKE=0` turns it off; authority is the receive capability in the first frame, nothing identifying in the URL; PC-W01..W06.
- **Client:** the HTTP adapter opens it only while the app is on screen and only if advertised, answers polls locally while a live socket vouches the queue is quiet, and falls back to polling on any failure (safety drain every 5 minutes). `Provider.onWake` lets the Core runtime collect at once.
- **Measured** (local Home, same Worker bundle, 3 messages and 120 s idle): 676 requests without it, 38 with it, 0 at idle; send-to-visible 0.4-0.9 s down to 0.1 s. Web Push evaluated and not built.
- D-205, R-426..R-429, T-172..T-173. Report: `docs/reports/2026-11-03-delivery-realignment-and-wake-channel.md` (also: where the shipped default departs from the tiers design, and the order to close each gap).

# 2026-11-03 PHT — ADR-0184: chat-history backup file (OMB-1)

- **Core:** `om_core::backup` exports one profile's conversations and messages to a sealed file (Argon2id in the host, HKDF-SHA-256, XChaCha20-Poly1305, 84-byte authenticated header, fresh salt and nonce) and imports it as read-only restored conversations. Ten typed refusals; all-or-nothing; no keys, routes or control state in the file. Bridge commands `backup_plan|export|inspect|import`; test vectors in `verification/vectors/om-backup-file-vectors.json`.
- **Web:** Settings > Backup file: save (password twice) and restore (file, password). Restored chats are labelled and have no composer.
- **Not built:** user-connected destinations (a person's own bucket or drive), the Portable Archive, a "have a backup file?" path in onboarding.
- D-204, R-421..R-425, T-169..T-171; two HKDF labels registered.

# 2026-11-02 PHT — web client: invitations are links people can open; setup asks for a name

- Invites are shared, copied and encoded as `https://<app address>/#invite/<token>` (token in the fragment, never sent to a server); Core keeps its own `om:invite/` form and is always given that. The app reads an opened link once, clears it from the address bar and asks "Accept this invite?" (first-run's last step, or a card above the chat list). Pasting or scanning accepts either form or a message around a link.
- After Accept the new chat opens at once and says it is waiting for the other person; their request now explains that the name is whatever the sender typed. A slow Home no longer reads "nothing was sent".
- Setup asks for the name the other person sees (required in the web copy; before, every chat partner was "Me").
- E2E: two-person flow on separate devices in Chromium, Firefox and WebKit (`invite-link.spec.ts`), plus opt-in `live-invite.spec.ts` against the deployed Home. `build:e2e` is built without a default Home so `production.spec.ts` still covers "not connected".

# 2026-10-28 PHT — ADR-0182: post-quantum (ML-DSA-65) co-signature on the release-root delegation

- **ADR-0182** (accepted by operator delegation): the delegation needs, besides the Ed25519 2-of-3 threshold, a valid ML-DSA-65 (FIPS 204) signature from one pinned software PQ root key held only in the operator's personal vault. Algorithm-tag/pin descriptor, domain-separated signed bytes, `pqRequired` epoch with a persisted never-lowered client floor (Ed25519-only chains accepted until then; unknown algorithms fail closed), rotation and the future Ledger path. Verifiers: TS client (`@noble/post-quantum` 0.7.1, MIT, exact pin) and `verify-release.mjs` (`node:crypto`), 56 new tests (`pq-cosign.test.ts`); ceremony commands `gen-pq-root`, `show-pq-root`, `pq-sign-delegation`, `pq-payload`, `pq-attach`, `--pq-required`; runbook addendum [`KEY-CEREMONY-PQ.md`](deploy/KEY-CEREMONY-PQ.md). D-203, R-418..R-420, T-167, T-168. No PQ key is generated or pinned yet (the pins are `null`); `ROOT_KEYS`, `PINNED_ROOTS` and `KEY-CEREMONY.md` are untouched.

# 2026-10-28 PHT — ADR-0181: first contact in core_kernel and Core-issued confirmation nonces

- **ADR-0181** (accepted by operator delegation): per-invite composite intro identity derived in Core; invite link commits to its key digest and the request key is trusted only from a descriptor it signs; requester AccountID hidden until acceptance (`ACCEPTED_UNBOUND`, then `ACTIVE` after both IntroIdentityBindings verify); Core issues the IntroductionTicket (empty `admission_proof`); cheap checks and a persisted 20/hour 100/day limiter before any decapsulation; local 16-entry first-contact chain cap; `IntroductionRequest.verification`; destructive confirmations become Core-issued single-use nonces (audit H2, M2). D-202, R-411..R-417, T-164..T-166.

# 2026-10-11 PHT — web client: real-browser e2e (Playwright)

- `make web-e2e`: 11 Playwright checks on Chromium, Firefox and WebKit from the shared browser cache (no downloads): PRF/synced/no-PRF passkeys via virtual authenticators, passphrase layer, fake-camera QR scan, service worker offline, headers. Real phones remain a V-006 pre-release item.

# 2026-10-11 PHT — ADR-0180: web vault passphrase layer; Suspend keeps its confirmation

- **ADR-0180:** records the Argon2id passphrase layer built in `reference_client_ui` (nested wrap under the PRF/device-key wrapper, versioned and floored parameters authenticated in the header, never a sole wrapper, no rate-limiting claim) and clarifies that "Suspend is one tap" still carries the UI-11 confirmation. D-201, R-409, R-410, T-163. V-006 pre-release criteria gain the low-end-phone unlock timing, a cross-vendor read of the nested wrap, and real-browser checks of camera scan, PRF and the service worker.

# 2026-10-11 PHT — ADR-0179: default theme is named OM Calm

- **ADR-0179:** the default reference theme is named OM Calm (was OM Clear in ADR-0159/0166). Display name only; ids `om.clear` / `data-theme="clear"` and palette values unchanged. Normative docs, specs, token display names and prototype labels updated; accepted ADR text and evidence left as history. D-200.

# 2026-10-11 PHT — ADR-0177 accepted (groups authorized); ADR-0178 PWA canonical, store-independent

- **ADR-0177:** accepted by the operator; `engineering_scopes.groups.authorized=true`, D-198. 4/12 scopes authorized.
- **ADR-0178:** PWA is the canonical client; native shells embed the same signed bundle and add only `PlatformAdapter` capabilities; no store dependency. D-199, R-407, R-408, T-162; amends ADR-0007/0044 framing.

# 2026-10-01 23:30 PHT — Groups verification: V-009, V-004 wire freeze, V-019; ADR-0174..0176, ADR-0177 proposed

- **V-009:** the Rust materializer derives authority from the raw control chain; the Python reference covers every baseline kind; registers are epoch-major, plus expiry (R-235), mentions and forwarding (R-239). 266 cases agree; REF-4 and MAT-1 fixed; ADR-0174, R-397..R-399.
- **V-004:** W1 wire freeze (types 28-31, `spec/cddl/group.cddl`, additive registries, W1 event-body overlay) with 383 vectors on two strict codecs, 105 semantic cases on two checkers (19 GroupHistoryBundle admission scenarios), two CDDL tools; ADR-0176, R-400..R-403, T-161, F-27..F-30. The Rust codec reads `OM_REG`.
- **V-019:** OM-level authenticated migration on OpenMLS `reboot` (no RFC 9420 ReInit in 0.9.0); 20 vectors, native and wasm32 byte-identical; ADR-0175, R-404..R-406.
- **Gates:** V-004, V-009 and V-019 pass pre-engineering under ADR-0167 ([`review`](verification/reviews/2026-10-01-claude-sonnet-5-5-groups-review.md)). `group_history` conformance suite specified. ADR-0177 proposes the `groups` unlock and awaits the operator.

# 2026-10-01 21:35 PHT — V-004 model and MLS probe, ADR-0173

- `GroupCommit.tla` (+ 7 configs, `models-v004.json`) and the OpenMLS 0.9.0 probe `verification/prototypes/v004-mls-ordering/` give V-004 its formal-model, MLS-library and partition-convergence evidence (6/8 pre-engineering criteria). `tools/run_tlc.py` now records a failed temporal property as `<temporal>`.
- ADR-0173: same-parent order key, immediate acceptance, losing-branch obligations, roster-gated recovery, `sequencing_timeout` minimum 30 s. GROUP_COMMIT §3.2 added. R-393..R-396, T-158..T-160, D-194.

# 2026-10-01 20:50 PHT — V-006 passes pre-engineering, ADR-0172

- V-006 (WebDeviceVault browser matrix) passes pre-engineering for macOS Chrome/Safari/Firefox, iOS Safari and Android Chrome; Windows Chrome/Edge untested and pre-release. Review F-20..F-23; R-391, R-392, D-193.
- ADR-0172 authorizes `reference_client_ui`. Authorized scopes: `core_kernel`, `provider_reference`, `reference_client_ui`.
- `PLATFORM_CAPABILITY_MATRIX.md` §3 (measured WebDeviceVault matrix) and a DeviceVault resolution section added.

# 2026-10-01 — V-006 device-bound, migration and phone results

- Probe sections 6 (device-bound credential availability) and 7 (new-origin migration via a recovery key) plus `collector.py`. Recorded on macOS Chrome/Safari/Firefox, iPhone Safari 26.6.1 and Android 16 Chrome 154. New-origin migration passes everywhere; PRF depends on the passkey provider (Bitwarden returns none, Google Password Manager and iCloud Keychain on macOS do); no device-bound credential from platform authenticators on macOS/iOS; Android's non-discoverable request gives a device-bound credential without PRF. V-006 stays open (see the prototype README).

# 2026-10-01 — V-006 macOS browser results

- Recorded Chrome 154, Safari 27.0.1 and Firefox 157 runs (`verification/prototypes/v006-web-vault/results/`). PRF works in all three; platform passkeys are iCloud-synced (not device-bound); Firefox lacks `signalCurrentUserDetails`; Safari needs a focus wait between chained prompts.
- Probe fixes: report survives the section 2 reload; section 5 uses `om-probe.localhost` (IP addresses are invalid RP IDs); focus wait between ceremonies.
- V-006 stays open: other platforms, device-bound path, new-origin migration and review are not done.

# 2026-09-29 12:18 PHT — W0 provider/client review, ADR-0170..0171

- ADR-0170: F-18 (PR-013 90% single-vendor-block survivability target, R-389), F-19 (measurement controls in
  PERFORMANCE_MEASUREMENT_PLAN.md, R-390), V-018 participant study moved to pre-release. D-191.
- Gates V-020, V-021, V-022 and V-023 pass pre-engineering (ADR-0167 review model).
- ADR-0171 authorizes `provider_reference` (D-192). Authorized scopes: `core_kernel`, `provider_reference`.
- New V-006 browser-matrix probe at `verification/prototypes/v006-web-vault/`.

# 2026-09-29 11:50 PHT — core_kernel review, ADR-0167..0169, engineering unlock

- ADR-0167: operator-directed single-vendor (Claude) review model, labelled in the gate ledger.
- ADR-0168: review findings F-14 (freeze lockout; freeze resolution may count a co-signed recovery vote and revoke
  non-signers), F-15 (V-005 harness scoped to W0, corpus regenerated to 758), F-16 (`enum_value_waves`; W0 `sig-role =
  1..6`), F-17 (normative `geo:` token grammar). New R-387/R-388, T-156/T-157, D-188..D-190.
- New evidence: `AccountControl_thief_freeze` pass config, `trap_thief_freeze` golden trace, 6 new ACS vectors, amended
  TLA/table cross-check, clean-room Rust extension implementation (`v005-extensions-rust`, Rust-dependent producer).
- Gates V-002, V-003, V-005, V-015, V-016 and V-017 pass pre-engineering. ADR-0169 authorizes `core_kernel`.

# 2026-09-29 10:21 PHT — ADR-0166 consolidation of the parallel design lines

- Imported `om-design-20260929-0634-PHT-reviewed-fixed.zip` (`checkpoint/20260929-0634`) and the R16C drop on top of it
  (`checkpoint/20260929-0902`), and recorded Run 7 unmerged as `checkpoint/20260929-0900` / branch `drop/20260929-0900`.
- Renumbered and merged Runs 2–7: ADR-0161..0165, D-182..186, R-361..386, T-139..155. Run 1 and Run 3's palettes were not
  adopted (see ADR-0166 §3–§4); Run 4's Q-048/DP-011 change was reverted and its DP-002/DP-007 clarifications kept.
- Renamed Run 2's schema to `spec/protocol/group-history-bundle.logical.schema.json`; rewrote ADR-0164 §8 for the
  ADR-0158 LAN profile; retargeted UI evidence to OM Clear tokens; replaced the Run-1 validator guard with an ADR-0166 one.
- Checks: validator OK at 1,363 files; `make verify-drop` 49/49 producers; docs, registry, protocol-evolution and
  continuity manifest (84 docs) clean.

# 2026-09-29 09:02 PHT — R16C V-008 Space/Publication wire freeze

- Closed the last repo-local V-008 criterion with ADR-0160 and canonical W3 CDDL/registry assignments for SpaceControlState, SpaceDelegatedIntent, PublicationControlState and PublicationEvent.
- Added typed wire bodies for moderation.redact and Topic operations; no W0 object identity changed.
- Added 19-vector Python/Node codec agreement evidence (9 positive, 10 negative), including SignedEnvelope framing and Publication sequence-chain rules.
- V-008 is now 6/6 repo-local; required independent review remains open. Engineering remains unauthorized.

## 2026-09-29 08:50 PHT — R16B repo-local executable/spec/vector evidence

- Added bounded fixed-semantics evidence for V-004: 531 cases close reducing-transition liveness, account-control send/add rules and immutable-incarnation stale reductions; V-004 is 3/7 repo-local.
- Credited the existing independent-tool ScopedPermissions TLC model after ADR-0122 resolved its formerly-open semantics, plus 24,637 new bounded authority cases; V-008 is 5/6, with only later-wave wire freeze still repo-local.
- Credited existing ServiceAuthority TLC and capability-broker evidence plus 68 new bounded service-authority cases; V-011 is 6/7, with only later-wave wire freeze still repo-local.
- Completed V-020 repo-local evidence at 9/9 with blocked-vendor/blocked-suffix survival simulations and 724 sponsor-revocation/non-sponsor-route cases; required independent review remains open.
- Added LanDeliveryProfile machine constants, 9 positive + 8 negative vectors with independent Python/Node agreement, and passive-observer/offline-first-contact mutation models; V-024 is 3/4, with real-browser WebRTC feasibility still open.
- Deliberately left V-013 wire freeze and V-014 archive freeze open because each would require a new interoperable protocol/crypto design decision rather than mere verification. Engineering remains unauthorized.

## 2026-09-29 08:22 PHT — R16A verification-gate triage

- Classified every V-001..V-024 pre-engineering blocker by independent-review, repo-local model/spec/vector, browser/runtime, independent-implementation, human-study or measurement-plan dependency.
- Closed V-005 ADR-0157 critical-prefix convergence with Python+Node evidence and strict-codec source updates; V-005 is now 13/13 repo-local criteria.
- Closed V-013's explicit full-member/export-only bridge-contract criterion; V-013 is 2/4.
- Credited existing V-023 verified-release lifecycle evidence and provider PC-I01..PC-I03 to V-020; V-020 is 7/9.
- Added `verification/results/r16a-gate-triage.json` and the R16A report. No independent, browser/device or human criterion was self-approved; engineering remains unauthorized.

## 2026-09-29 08:05 PHT — R15 UI/UX architecture integration / ADR-0159

- Reconciled the standalone OM UI/UX design track into the authoritative architecture rather than keeping a parallel design tree.
- Replaced the stale fixed `Chats / Calls / People` UX seed with a Chats-first compact shell, user-composable destinations, bottom-reachable Omnibar and composer↔Omnibar semantic morph.
- Added the explicit semantic Action Registry → typed Core intent boundary; security-critical UI actions cannot bypass Core policy.
- Reconciled architecture-mandated V1 UX including scheduled send, eligible-device private draft sync, Spaces/Rooms/nesting, threads/Topics, Publication, polls, rich text, stickers/bounded loops, disappearing/view-once, ContactCapsule/MessageRequest, privacy link previews and selective report/evidence.
- Integrated T0–T4 sponsored Home/client-origin onboarding, recovery-on-by-default, Protection profiles, device Suspend/quarantine, pending/final revocation and Safety Freeze.
- Added ADR-0159 / D-181, R-351..R-360, canonical UX docs, action→Core mapping, detailed contracts/tokens/icons/media/prototypes and R15 reconciliation trace under `docs/ux-design/`.
- Validation: architecture/docs/registry/continuity checks pass; all 44 portable phase-1 evidence producers were observed passing in bounded execution. V-018/V-022 and all other required independent/device/human gates remain open; engineering remains unauthorized.

## 2026-09-29 06:34 PHT — independent remediation / ADR-0157–0158

- OpenAI GPT-5.6 Sol independently reviewed Anthropic-authored ADR-0154–0156 and recorded the review under `verification/reviews/2026-09-29-gpt-5-6-sol-adr0154-0156-independent-review.md`.
- **ADR-0157:** closed future critical-extension downgrade divergence with the reserved `om.critical.*` namespace; split implementation-private `DeviceHistorySnapshot` from interoperable group `GroupHistoryBundle`; made scheduled-send queues compose-intent-only until actual send.
- **ADR-0158:** resolved A-055 with LanDeliveryProfile v1: 900 s epochs, K=8, purpose-separated pair/invite rendezvous, encrypted WebRTC signalling that hides SDP/ICE credentials, ordered/reliable DataChannel framing, 16 KiB chunks, bounded backpressure, ephemeral `om+lan://` RelayEntry reuse of the frozen sealed-delivery route binding, and ordinary IntroGate/MessageRequest first-contact authority.
- Added `spec/cddl/lan.cddl`, LAN numeric-field/domain-separation registrations, R-346..R-350 and T-136..T-138; updated V-004/V-005/V-024 criteria.
- A-055 is resolved and `design_open=0`; `local_delivery` remains unauthorized behind V-024. New OpenAI-authored ADR-0157/0158 changes still require different-vendor review; the consolidated `core_kernel` review still needs a non-OpenAI reviewer.
- Current-tree validation, docs, registry and 79-document continuity checks pass. Portable producers 1–30 passed under the aggregate runner before the execution wrapper stopped it while producer 31 was starting; producers 31–44 were then run directly and all passed. No product engineering was performed.

## Parallel Run line (Runs 1–7), consolidated by ADR-0166

Historical entries as delivered in `checkpoint/20260929-0900`, with IDs renumbered by ADR-0166. Run 1's ADR-0157 and Run 3's palette/preset changes were not adopted.

### 2026-09-29 — Run 5 implementation-readiness hardening / ADR-0163

- Added ADR-0163 and [`IMPLEMENTATION_READINESS_AND_TRANSACTION_CONTRACT.md`](docs/process/IMPLEMENTATION_READINESS_AND_TRANSACTION_CONTRACT.md): stable logical-operation identity, unknown-outcome retry semantics, durable-before-release crash rules, canonical Core/UI outcomes and explicit implementation layering.
- Replaced the group crash/retry checklist with a durable `INTENT_DURABLE -> CANDIDATE_PREPARED -> PUBLISHED_UNCONFIRMED -> ACCEPTED` local journal, with exact prepared MLS Commit persistence, tentative-branch isolation and deterministic supersede/rebase behavior. V-004 remains open for its formal/runtime/wire/independent evidence.
- Added `machine/engineering_scope_contracts.json` for all 12 scopes, mirroring machine-owned authorization dependencies while separately recording integration prerequisites, normative sources, restart contracts, retry/error semantics and forbidden shortcuts.
- Strengthened provider lost-response idempotency: `request_id` semantics survive provider restart for the advertised retry horizon; same ID with different authenticated operation context is rejected.
- Added Core/UI `PendingReconciliation` semantics and restart-safe reconstruction rules; timeout after transmission is not silently converted to terminal failure or a new semantic operation.
- Corrected stale engineering-handoff scope/gate presentation and one-to-one/group wording. Added D-184, R-372..R-375 and T-146..T-147 plus validator guardrails. Engineering remains unauthorized and no frozen W0 wire shape changes.

### 2026-09-29 08:45 PHT — Run 4 integration/adversarial release-candidate pass

- Added no new architecture ADR: the latest design decision remains ADR-0162 and `design_open=0`.
- Reconciled Q-048/DP-011 with ADR-0162: the initial curated families OM Calm, Evergreen, Warm Slate and Violet are no longer incorrectly listed as deferred.
- Narrowed DP-007 to the genuinely unsettled aggregate/decoded/platform-specific theme budgets and catalog UX; schema-frozen 256-asset and 32 MiB-per-asset safety ceilings remain fixed.
- Corrected `ENGINEER_START_HERE.md` from eleven to all twelve machine-owned scopes and explicitly retained `local_delivery` behind V-024.
- Removed the stale `.github/workflows/verify.yml` file-registry entry and aligned the curated-theme JSON license with the existing REUSE/UX-JSON Apache-2.0 policy; clarified `LICENSE.md`.
- Added file-registry consistency to `make check` and a validator guard for the corrected deferred-theme/scope/licensing boundaries.
- Final Run-4 checks: 885 current files; docs/file registry clean; continuity 81/81; portable evidence 46/46 producers pass in bounded execution.
- Engineering remains unauthorized; V-002/V-003/V-004/V-005/V-024 external/formal/runtime/two-codec obligations remain open.

### 2026-09-29 08:20 PHT — Run 3 product/UI integration audit / ADR-0162

- Reconciled the canonical shell with OM's conversation-first direction: no mandatory Chats/Calls/People tab bar; the default workspace centers conversations plus a profile-local Omnibar, while Calls/People remain contextual/searchable and optionally pinnable.
- Hardened adaptive navigation: profile-local bounded ranking facts, no network query on typing, no trust/authority inference from rank, exact-match protection, stable armed keyboard target across asynchronous result insertion, clear/disable/remove controls, and no bypass of destructive/security confirmation.
- Added the functional visual-language contract: semantic color roles, accessible OM Calm light/dark seed palette, stable semantic icon IDs and geometry, non-color cues, stronger authored focus target, and curated preset families.
- Hardened theme bundles: semantic/security icons are not replaceable by untrusted theme assets; `icon` assets are decorative only; activated bundles require both light/dark variants; traversal/absolute/backslash-style asset paths are rejected; asset size/kind/hash are explicit; density, motion and alert/accessibility behavior stay user-owned.
- Hardened sign-language/visual-call ergonomics: a user-pinned participant survives active-speaker changes and captions/layout should preserve face/hands visibility where possible.
- Added ADR-0162, D-183, R-365..R-371, T-143..T-145, `NAVIGATION_AND_OMNIBAR.md`, `VISUAL_LANGUAGE_COLOR_ICONS_AND_ASSETS.md`, current UI research references, curated theme presets and executable UI evidence. V-021 now has 11/11 repo-local criteria evidenced but remains open for its independent/pre-release obligations.
- ADR-0162 UI integration evidence passes **38/38 cases**; portable drop evidence passes **46/46 producers** in bounded execution; continuity manifest passes **81/81 documents**. Final checkpoint state: 884 current files, 350/350 requirement traces, 134 threats, 181 decisions/159 ADRs; `design_open=0`; engineering remains unauthorized.

### 2026-09-29 07:20 PHT — Run 2 protocol/security semantic audit / ADR-0161

- Made `permanently_revoked_devices` a terminal DeviceID tombstone across messaging/control eligibility; returning hardware/restore must use a fresh DeviceID and credential.
- Added deterministic branch-tolerant convergence for RelaySet and BlobLocationRecord: exact +1 previous-hash continuity, out-of-order child reconsideration, current terminal-signer eligibility and arrival-order-independent winner selection without changing frozen W0 fields.
- Hardened interoperable Room HistoryBundle with Room/recipient/membership/state binding and strict isolation from live ConversationEvent dedupe and all Room/control reducers; added a pre-freeze logical contract for V-004 to freeze later.
- Pinned ACS `minimum_crypto_profile` to the `one_to_one` security-generation axis; group-only profiles are invalid ACS minima, group generation cannot order ACS transitions, and Room/group floors remain separate.
- Corrected stale T-133 residual text after ADR-0157.
- ACS bounded model: 16,200 cases, 0 violations, 57 vectors. ADR-0161 protocol-semantics harness passes all current branch/history/device cases; the V-003 floor model passes 17/17 vectors including the cross-domain generation negatives. Portable drop evidence passes **45/45 producers**.
- Added D-182, R-361..R-364, T-139..T-142, invariants A9/G2/D2, conformance cases ID-06/NT-07/AT-07, and strengthened V-002/V-003/V-004 criteria. Final state: 876 current files, 343/343 requirement traces, 131 threats, 180 decisions/158 ADRs, 79/79 continuity documents; `design_open=0`; engineering remains unauthorized.

### 2026-09-29 06:07 PHT — Run 1 semantic follow-up / ADR-0157

- Closed a mixed-version critical-extension convergence hole: all future critical key-23 extensions use a wire-visible `!` namespace; unknown `!` IDs reject even if a malicious sender clears `ExtEntry.critical`; existing `om.acs.fork_ack` and `om.acs.legacy_policy` are the only grandfathered critical IDs outside that namespace.
- Corrected ADR-0156's over-broad sync namespacing: same-account implementation-private history is `AccountHistorySnapshot`; Room `HistoryBundle` is interoperable group protocol state and must be wire-frozen under V-004.
- Resolved A-055 with ADR-0157 `LanDeliveryProfile-v1`: 15-minute secret-derived rendezvous epochs, K=8 fixed-cardinality advertisements, TLS 1.3 exporter-bound channel proof, ephemeral existing `RelayEntry` + route-bound `SealedDeliveryKeyRecord`, ordinary sealed 1:1 delivery / MLS group delivery, normal MessageRequest/IntroGate authority, distinct-pool AsyncKeyBundle serving, and bounded pull/range encrypted-blob transfer. PWA local delivery is unavailable unless an equivalent channel-bound local transport exists.
- Added ADR-0157 semantic validator guardrails and 23 `future-critical-cleared-bit` V-005 negative vectors. Node rejects all 23 as `unknown_critical_extension`; portable Python/Node extension evidence agrees 30/30 including the cleared-bit `!` case; the Rust/two-codec rerun remains explicitly open because this environment has no Rust toolchain.
- Refreshed the portable drop verification suite in bounded execution: **44/44 producers pass**; the wrapper ended the first invocation after 1–29 passed and the second completed 30–44 with no failure.
- `design_open=0`; engineering remains unauthorized. V-024 remains open for exact LAN CDDL/vectors/models/runtime/real-LAN interoperability evidence, and V-005 has one new ADR-0157 criterion open.

## 2026-09-28 23:00 PHT — independent architecture review (ADR-0154–0156)

- Imported the Run 10A drop as `checkpoint/20260928-2200` (its stale contract snapshot would have stamped it 20260927-0842) and reviewed it as the different-vendor architecture reviewer; report in `docs/reports/2026-09-28-independent-architecture-review-run10a.md`.
- **ADR-0154:** verifier runtime segment = one OS boot session; guarded wall-assisted gap credit for Recommended web verifiers with a final authenticated veto sweep (R-340, T-132, V-002 +1 criterion, 8/8 scenarios, 6/6 mutations).
- **ADR-0155:** non-critical registered extensions never invalidate the containing object; location cards create-only, single-point and suppressed after edits; list annotations bound to the carrying event (R-341, T-133, V-005 +1 criterion; extension 29/29 and rich-list 35/35 Python↔Node; both V-005 strict codecs aligned, corpus rerun unchanged).
- **ADR-0156:** LAN wire binding becomes open item A-055 under new W1 scope `local_delivery` and gate V-024; later-wave gates require frozen CDDL plus two-codec vectors; scheduled send and sync namespacing specified; design blockers now block only their listed scopes (R-342..R-345, T-134, T-135).
- Stale single-identity wording fixed; SNAPSHOT restructured; contract snapshot updated; portable phase-1 44/44.
- State: `design_open=1`, 24 gates (23 pre-engineering open), 0/12 scopes authorized; engineering remains unauthorized.

## 2026-09-28 22:00 PHT — Run 10A residual V1 boundary audit

- completed the final bounded residual post-V1-to-V1 scope audit after Runs 6A–9B;
- promoted **zero** additional features: the remaining deferrals now reflect real crypto/authority/privacy/parser/platform-policy/carrier/API/measurement costs rather than arbitrary sequencing;
- rechecked SMS/MMS/RCS against current Android/Google platform policy and APIs, including Android API 37 `AlternativeMessageTransportService`; the existing `TransportAdapter`/provenance boundary is sufficient to add carrier integrations later without core redesign;
- classified exact privacy-preset defaults, UI framework/breakpoint/theme/font/motion values and IndexedDB/OPFS crossover as measurement/product choices behind already-frozen abstractions, not missing V1 semantics;
- added no ADR, machine decision, requirement, threat, wire/schema change or verification criterion; Run-9B evidence and the active consolidated different-vendor review handoff remain unchanged.

## 2026-09-28 21:22 PHT — Run 9B final V1 platform evidence closure

- Added replaceable-Android-wake bounded evidence: 13/13 scenarios pass and 8/8 message/authority/linkage mutations are caught across FCM, UnifiedPush-compatible, persistent and `none` transitions.
- Added desktop/PersonRecord endpoint evidence: 12/12 scenarios pass and 10/10 semantic/profile/export mutations are caught across PWA/mobile/macOS/Windows/Linux capability surfaces and explicit local contact export.
- Added ADR-0153 / D-175 to correct the stale-registration privacy overclaim: unconfirmed provider-side retirement is residual metadata/wake exposure with provider-defined duration unless an enforceable finite lease is declared; obsolete wake handles never become fetch/message/account authority.
- Closed the new ADR-0152 repo-local criteria: V-015 is 16/16 and V-021 is 10/10; required independent-review and pre-release obligations remain open.
- Reactivated the consolidated different-vendor review handoff; engineering remains unauthorized.
- Refreshed all **43/43** portable producers in bounded execution; a monolithic retry was wrapper-terminated after producers 1–18 passed while producer 19 was starting, with no evidence failure.

## 2026-09-28 20:42 PHT — Run 9A final V1 platform-base promotion

- added ADR-0152: native desktop is a V1 reference-family target over shared Core/UI/PlatformAdapter semantics;
- made Android wake explicitly replaceable across FCM, UnifiedPush-compatible, persistent encrypted wake/fetch and none, with no identity/correctness authority;
- promoted explicit local PersonRecord cleanup/export UX with preview, permission, provenance preservation and no continuity-authority effect;
- reconciled stale current-design language for rich lists, account-private preference sync, desktop deferral, alternate Android wake and contact cleanup;
- added D-174 and R-337..R-339; intentionally reopened one repo-local criterion in V-015 and one in V-021 for Run 9B; independent review is paused and engineering remains unauthorized.

## 2026-09-28 19:37 PHT — Run 8B additional V1 evidence closure

- added ADR-0151 to resolve the rich-list known-schema-rejection versus non-critical semantic-fallback ambiguity without changing valid ADR-0150 encodings;
- added LAN/WAN EventID + blob-backfill reconciliation evidence: 8/8 scenarios, 6/6 mutations caught;
- added `om.rich-list.v1` two-implementation evidence: 34 vectors, 34/34 Python↔Node verdict and deterministic-CBOR agreement;
- added LAN privacy/resource trace: 9/9 scenarios, 6/6 mutations caught;
- added PWA/Android/iOS reference-family capability-parity evidence: 8/8 scenarios, 5/5 mutations caught;
- reconciled repo-local gate progress to V-003 13/14, V-005 11/11, V-015 15/15 and V-021 9/9; independence records remain open and engineering remains unauthorized.
- all **41/41** portable evidence producers pass in bounded batches; architecture/docs/registry/continuity checks are clean at 851 current files and 79/79 continuity documents.

## 2026-09-28 19:10 PHT — ADR-0150 / Run 8A

- Promoted optional privacy-preserving offline-LAN message/file delivery into V1 without making local discovery universal or authoritative.
- Registered bounded `om.rich-list.v1` list presentation with deterministic W0 fallback binding and no RichTextV1 grammar change.
- Made Android and iOS explicit V1 reference-family targets while preserving PWA-first sequencing.
- Added D-172, R-334..R-336 and T-129..T-131; reopened one repo-local criterion each in V-003/V-005/V-015/V-021 for Run 8B.
- Paused the consolidated different-vendor review until Run 8B evidence is current.

## 2026-09-28 18:21 PHT — Run 7B ADR-0149 adversarial evidence closure

- added causal/revocation/restore account-private-sync hardening evidence: 8/8 scenarios, 6/6 mutations caught; V-003 is 12/13 with independent model review remaining;
- amended the voice/location extension corpus to ADR-0149 integer-key payloads and 24 vectors with 24/24 Python/Node agreement; added registry/object/criticality/schema hardening evidence; V-005 is 10/10 and pre-engineering passed;
- added ProfileExecutionContext TOCTOU evidence: 8/8 scenarios across async paths/independent windows, 5/5 retargeting mutations caught; V-021 is 8/8 repo-local with independent review remaining;
- added update role/key/policy authorization evidence: 13/13 scenarios, 8/8 substitution/threshold/root-chain mutations caught; V-023 is 9/9 repo-local with independent review remaining;
- reactivated the consolidated different-vendor core-kernel reviewer handoff; engineering remains unauthorized.

## 2026-09-28 17:33 PHT — Run 7A ADR-0149 promoted-V1 adversarial hardening

- registered/object-scoped/schema-bound `om.voice-note.v1` and `om.location-card.v1` using integer-keyed canonical extension structs;
- bound static-location fallback to the exact canonical `geo:<lat-fixed-7>,<lon-fixed-7>` token and defined mismatch as ignore-extension/render-W0-fallback;
- hardened account-private sync with authenticated per-origin causal context, future-HLC quarantine, revocation checks, tombstone-wins anti-resurrection, draft-parent binding and stale-backup non-republication;
- required immutable `ProfileExecutionContext` for profile-sensitive async work and independent windows so profile switching cannot retarget callbacks;
- hardened update agility to distinct authorized role/key/algorithm/root-policy thresholds with sequential dual-threshold root rotation;
- added D-171 / R-330..R-333 / T-125..T-128 and deliberately reopened one Run-7B criterion each in V-003, V-005, V-021 and V-023; external review is paused and engineering remains unauthorized.

## 2026-09-28 17:18 PHT — Run 6B ADR-0148 evidence closure

- added bounded account-private sync evidence: 6/6 scenarios, 4/4 forbidden mutations caught; V-003 is now 11/12 with independent model review remaining;
- added a 20-vector `om.voice-note.v1` / `om.location-card.v1` corpus with independent Python/Node deterministic-CBOR/semantic agreement; V-005 is now 9/9 and pre-engineering passed;
- completed V-021 repo-local evidence (7/7) for personal-grant notices, PlatformAdapter capability mapping, ClientHost root/transparency constraints and multi-profile isolation; independent review remains open;
- completed V-023 repo-local update-lifecycle/signature-agility evidence (8/8), with 15/15 scenarios and 5/5 security mutations caught; independent review and live pre-release drills remain open;
- reactivated the consolidated different-vendor `core_kernel` review handoff; engineering remains unauthorized;
- refreshed all 33 portable evidence producers successfully in bounded batches.

## 2026-09-28 16:30 PHT — Run 6A ADR-0148 V1 product-base promotion

- promoted visible multi-IdentityProfile switching into the V1 reference-client baseline while preserving strict profile/push/cache/deep-link isolation;
- promoted bounded same-profile account-private E2EE sync for drafts plus selected non-authoritative preferences, with concurrent-draft loss protection and explicit authority/security/provider/push/vault exclusions;
- standardized non-critical `om.voice-note.v1` and one-shot `om.location-card.v1` presentation extensions beside W0-valid fallbacks, without changing the frozen W0 body grammar;
- made first-public-release software metadata/verifiers algorithm-agile and ML-DSA-65 co-signature-ready under owner-pinned root policy, without turning distribution keys into OM protocol identity;
- intentionally reopened local evidence obligations in V-003, V-005, V-021 and V-023 for Run 6B; the consolidated different-vendor review handoff is paused and engineering remains unauthorized.

## 2026-09-28 15:22 PHT — Run 5B ADR-0147 executable closure

- added crash-safe verifier-local recovery timer evidence: 5/5 normative restart/restore scenarios pass and 2/2 forbidden acceleration mutations are caught;
- added bootstrap lifecycle/restore evidence: 5/5 scenarios pass and 4/4 mutations are caught for hidden request expiry, ninth-after-prune, stale OPEN/RESERVED/private-key restore and stale replay-only restore;
- reconciled the ADR-0146 harness so MessageRequest v1 no longer carries a fictitious independent `request_expires` input;
- closed the new repo-local V-002/V-003/V-015 criteria, yielding 9/10, 10/11 and 14/14 respectively; remaining blockers are independent review / phase independence;
- reactivated the consolidated different-vendor review handoff; engineering remains unauthorized.
- all 29/29 portable evidence producers pass in bounded batches; validator/docs/79-document continuity checks pass.

## 2026-09-28 14:43 PHT — Run 5A ADR-0147 normative lifecycle/restore closure

- froze the MessageRequest bootstrap acceptance deadline as the authenticated minimum of reply-route and reply-delivery-key expiry, with no hidden local request-expiry value;
- made the eight-candidate OPEN budget durable and non-replenishable across rejection/GC, pinned replay-only expiry/GC, and excluded live bootstrap state from historical restore;
- defined crash-safe conservative monotonic-duration persistence for recovery-alone activation and related security-critical local durations;
- intentionally left the new V-002/V-003/V-015 evidence criteria open for Run 5B.

## 2026-09-28 10:10 PHT — Run 4 final bootstrap/resource closure

- accepted ADR-0146 / D-168 / R-318..R-319 / T-119..T-120 and added M8;
- atomically terminalized all losing `RESERVED` bootstrap candidates on every MessageRequest exit from `OPEN` before request-scoped key destruction;
- clarified `reply_route` as one logical response with exact retries and at most 8 distinct candidate wrappers while open, rather than one physical deposit;
- bound sealed-wrapper expiry to delivery-key/route/request acceptance and bounded replay/tombstone retention without imposing a globally short offline-delivery lifetime;
- added focused V-003/V-015 executable evidence and removed stale historical wording that still called K2/EventID dedupe-before-ack unspecified.

## 2026-09-28 09:17 PHT — Run 3 ADR-0145 final bootstrap closure

- closed the lost-ack liveness gap by recognizing an existing exact `COMPLETE` replay before live delivery-key lookup/HPKE, allowing completed bootstrap private-key destruction without breaking idempotent retry;
- made exactly one logical bootstrap response authoritative per MessageRequest, with first valid crash-consistent commit winning recipient-device races and different/losing wrappers unable to create another branch;
- made winning bootstrap acceptance, authenticated recipient binding/imported established delivery state, inner dedupe, replay `COMPLETE` and request `COMPLETE_REPLAY_ONLY` closure one crash-consistent transition;
- added ADR-0145 / D-167 / R-317 / T-118 and focused V-003 evidence: 5/5 scenarios pass and 3/3 deliberate mutations are caught;
- V-003 is now 8/9 with only independent review remaining; engineering remains unauthorized.

## 2026-09-28 08:57 PHT — Run 2 ADR-0144 executable closure

- added `sealed_delivery_adr0144_composition.py`, a focused V-003 bounded harness for request-scoped `reply_delivery_key` semantics and stale-ACS × `RESERVED` composition;
- 12/12 scenarios pass and 7/7 deliberate security mutations are caught, including premature stale-state `REJECTED`, wrong route/profile/expiry, key/id reuse, cross-request transplant and authority promotion;
- marked the ADR-0144 local V-003 criterion met, making V-003 7/8 with only independent review remaining;
- activated the consolidated different-vendor review brief and compatibility handoff; engineering remains unauthorized.

## 2026-09-28 08:12 PHT — Run 1 pre-review semantic hardening (ADR-0144)

- made MessageRequest `reply_delivery_key` fresh/request/profile/route/expiry scoped with explicit lifecycle disposal and no promotion into relationship authority;
- composed sealed-delivery `RESERVED` replay state with stale trusted-ACS refresh so temporary authentication indeterminacy cannot become premature terminal `REJECTED`;
- added R-315/R-316, T-115..T-117, M7 and strengthened M6/V-003 traceability;
- reconciled A-020 with ADR-0111;
- added one intentionally-open V-003 local composition-evidence criterion for Run 2; external review is staged until that evidence closes.
## 2026-09-28 05:30 PHT — Run 3 pre-Opus reconciliation

- reconciled V-002/V-003/V-015/V-016/V-017 progress prose to the authoritative gate ledger without changing gate passage;
- reconciled stale V-016 prototype metadata/README to ADR-0121/0122/0123 while preserving recorded TLC outcomes;
- rewrote the final independent-review brief around `make verify-drop` for raw ZIPs and full `make verify` only in a tool-complete Git worktree;
- converted `verification/CLAUDE_OPUS_5_5_HANDOFF.md` into a stable redirect to the consolidated independent-review brief;
- removed stale V-002 evidence aliases for the retired `AccountControlState` files and updated the TLA+ pin example to the current `AccountControl.tla` / `AccountControl.cfg`;
- refreshed agent/verification guidance and snapshot state for the final pre-Opus checkpoint;
- reran `make verify-drop`: 24/24 portable producers plus validator/docs/79-document continuity manifest passed; stronger committed Rust/TLC evidence was preserved because this runner lacks that toolchain/network.

## 2026-09-27 18:08 PHT — V-001 ADR-0140 and ADR-0142 runtime completion

- added bounded sealed-delivery HPKE verification under the existing V-001 prototype, reusing the pinned draft-ietf-hpke-pq-05 hybrid suite with ADR-0142 route-bound info/AAD, padding buckets and explicit sender-authentication separation;
- added runtime checks for all five padding buckets, wrong route/key/expiry, route/info and AAD tampering, encapsulation/ciphertext tampering, malformed buckets, and no clear-sender fallback;
- added ADR-0140 freshness persistence/reload, cross-provider migration, lower-generation rollback, equal-generation equivocation and device/profile/generation/provider-pool one-time-key transplantation cases;
- reviewed the intentional vector drift, regenerated the canonical corpus and extended the independent Python checker and current-tree result report;
- full V-001 runner passed on native, wasip1 and Node/V8: 90/90 selftests, Python vectors 236/236, HPKE KATs 33/33 per runtime, ACVP 80/80 per implementation, and persistence 249 steps / 367 messages;
- repository-wide `make verify` passed phase-1 evidence (347,316 bounded cases), all 83 configured TLC outcomes, architecture validation, docs checks and registry immutability;
- V-001 pre-engineering is 13/13 passed; the overall gate remains open for separate pre-release obligations and engineering remains unauthorized.

## 2026-09-27 17:23 PHT — V-001 F-9 independent re-review

- GPT-5.6 Sol independently accepted the ADR-0135 §7 / ADR-0136 rule 4 responder-side `IK_A` binding remediation for review finding F-9;
- recorded V-001 criterion 10 met and added the focused review as evidence, bringing V-001 to 11/13 pre-engineering criteria;
- reran the ADR-0140 and ADR-0142 bounded/static checks successfully; no current Rust/native/wasm execution is claimed because this runner lacks Rust/Cargo/Wasmtime and outbound network;
- the only remaining V-001 pre-engineering items are the ADR-0140 current runtime rerun and ADR-0142 sealed-delivery HPKE runtime evidence; engineering remains unauthorized.

## 2026-09-27 16:44 PHT — V-005 Rust/CDDL verification

- reproduced the cross-gzip false failure and changed the runner to compare decompressed canonical JSON; no vectors changed;
- ran the pinned Rust strict codec, Node strict codec, Rust CDDL 0.10.7 and Ruby CDDL 0.12.14 against the current 735-vector corpus;
- Rust and Node had zero mismatches; both CDDL validators agreed on 399 applicable cases; all 276 generated examples had zero unexpected Rust strict-codec rejections;
- recorded Cargo and canonical corpus SHA-256 in the machine result, and marked V-005 pre-engineering 8/8 passed with independence satisfied;
- overall V-005 remains open for its pre-release criterion; other gates and engineering authorization are unchanged.

## 2026-09-27 13:08 PHT — verification continuation / ADR-0143 crash-safe sealed delivery

- attempted the Run-3 next item first: the current V-005 Rust/CDDL rerun remains blocked because this runner has no Rust toolchain and outbound DNS cannot reach rustup; no historical result was relabeled current;
- added a focused V-003 sealed-delivery state model covering key refresh/overlap/revocation, expiry, route binding/migration, exact retry, replay collision, persistence failure, no clear fallback and inner-auth authority;
- found and corrected a crash-consistency ambiguity where a crash after durable outer replay reservation but before inner acceptance could make an exact retry look terminal and lose the message;
- accepted ADR-0143 / D-165 / R-314: durable replay state is `RESERVED` / `COMPLETE` / `REJECTED`, exact-wrapper `RESERVED` retries resume, and inner K2 state plus `COMPLETE` commit before app-visible release/ack;
- focused V-003 result is 15/15 passing scenarios with 5/5 deliberate mutation controls caught; the existing sealed-delivery state criterion is now met, leaving V-003 open only for independent review (6/7 pre-engineering criteria);
- V-001 sealed-delivery HPKE execution, V-005 Rust/CDDL agreement and V-015 real traces remain open; engineering remains unauthorized.

## 2026-09-27 11:19 PHT — Run 3 established 1:1 sealed delivery (ADR-0142)

- promoted sealed delivery into W0 for ACTIVE accepted 1:1 relay/mailbox deposits, with no clear-sender fallback under CryptoProfile 1 and no weakening of inner sender/session authentication;
- added signed route-bound `SealedDeliveryKeyRecord` (type 22) and unsigned HPKE `SealedDeliveryEnvelope` (type 23), keeping large hybrid delivery keys out of `RelaySet`;
- added the one-request `reply_delivery_key` bootstrap to `MessageRequestPayload` so the first post-acceptance response can already be sealed without treating first contact as established traffic;
- froze the existing draft-ietf-hpke-pq-05 MLKEM768-X25519/HKDF-SHA256/ChaCha20Poly1305 suite for sealed delivery, exact key/encapsulation lengths, route/info/AAD domains, padding buckets, fresh delivery IDs, replay-before-release and cross-route reseal rules;
- changed established mailbox metadata descriptors/models so sender identity/device correlators and Double Ratchet header shape are absent by design while residual timing/size/source-network/volume/opaque-route leakage remains declared;
- expanded V-005 to 735 vectors (71 positive / 664 negative); Python generation + Node strict decoding agree on every current verdict/error class, and the dedicated ADR-0142 plus metadata bounded checks pass;
- Cargo/Rust and the current CDDL two-codec rerun are unavailable in this runner, and real V-015 packet/provider/browser traces remain open; engineering remains unauthorized.

## 2026-09-27 08:42 PHT — Run 2 security semantics/spec consistency (ADR-0141)

- made `om.acs.legacy_policy` critical/fail-closed across current CDDL, registries, machine queue/decisions/requirements and conformance semantics while keeping activation later-wave/off by default;
- added normative bearer-capability transport hygiene: encrypted/authenticated authorization transport, no URL/query/fragment/cookie placement, no-referrer/cross-origin leakage, `no-store`, and log/analytics/crash redaction;
- defined RecoveryRecord v1 monotonic record generation/recovery epoch/last-known ACS observation, stale-snapshot rollback handling and mandatory revalidation of provider-mutable data;
- made RecoveryRoot metadata-confidentiality exposure explicit and added optional independently held `RelationshipRecoveryKey` split custody for Maximum Privacy;
- corrected passkey privacy wording, froze all assigned W0 domain labels and the default 300-second skew, and removed stale `proposed` semantics from frozen AccountControlState fields;
- reconciled stale A-035 group-call text with ADR-0132 participant-only SFrame media-key delivery and strengthened semantic closure guardrails;
- regenerated V-005 to 681 vectors (69 positive / 612 negative); Python generator + Node strict harness agree on all 681 current cases; Rust/CDDL two-codec evidence remains open because Cargo is unavailable;
- Run 3 sealed delivery and later v1-scope conveniences remain outside this checkpoint; engineering remains unauthorized.

## 2026-09-27 08:08 PHT — Run 1 AsyncKeyBundle/prekey remediation (ADR-0140)

- pulled the unlinkable AsyncKeyBundle design into v1: retired provider-visible ACS keys 3/4; relationship-pinned ACS now supplies device authority;
- added cross-provider signed-prekey generation rollback/equivocation state and monotonic restore/private-sync semantics;
- context-bound one-time prekeys to device/profile/generation/provider pool/kind/key id/public key and documented compromise rotation;
- updated provider/recovery contracts, metadata descriptors, CDDL/registries, logical schemas, V-001 source and V-005 vectors;
- regenerated 679 V-005 vectors and passed the current Node/Python checks plus the dedicated ADR-0140 bounded checker;
- no Rust toolchain was available, so current V-001 native/wasm/vector evidence and V-005 Rust/CDDL agreement were not claimed; V-005 two-codec passage is intentionally reopened;
- sealed sender/SPQR and Run 2+ remediation are outside this checkpoint; engineering remains unauthorized.

## 2026-09-26 23:45 PHT — final architecture design closure (ADR-0139)

- completed Set 2: whole-canonical-tree normative ambiguity sweep, full requirement/threat/decision/invariant traceability closure, 11-scope adversarial architecture pass and definitive engineering handoff;
- fixed the final semantic ambiguities: SecurityAdvisory lifecycle cannot lower an established relationship floor, and frozen W0 CDDL/registries/domain-separation rules outrank logical modeling schemas for wire bytes;
- reconciled stale current-document references to already-resolved A-032/A-035/A-045/A-046 and clarified that `OMA-ENC-1-candidate` is verification-only until V-014 freezes a reviewed production archive profile;
- added `machine/security_invariant_traceability.json` and the design-only Set-2 closure auditor; all 288 requirements are traced, all 93 threats have valid references/mitigations, all 32 named security invariants are mapped, and all 161 decisions are indexed;
- final adversarial review covers authority laundering, optional security context, stable correlators, fail-open/ABA/downgrade/recovery/provider-colocation/multi-device/multi-account/portability/offline/update/resource-exhaustion boundaries across all 11 engineering scopes; no additional blocking architecture choice remains;
- replaced the stale inactive/pending-freeze engineering handoff with a design-frozen source-of-truth/precedence and architecture-change contract;
- Protocol Continuity Bundle manifest check remains clean at 79 normative architecture/constitution docs; a 372-file disposable-probe bundle builds and verifies offline;
- no TLC, Rust, Wasm/native build or product engineering was run; all engineering scopes remain unauthorized and `engineering_authorized=false`.

## 2026-09-26 23:02 PHT — design closure set 1 (ADR-0138)

- resolved the remaining design queue A-030/A-031/A-036/A-054: narrow verifier-local LegacyPolicy retirement; a later unlinkable-account AsyncKeyBundle target; explicit no-deniability claim for v1 MLS groups; and a later sealed-sender delivery profile;
- replaced routine provider AccountID/DeviceCredential/ACS administration with independent provider/resource-scoped opaque capabilities that confer no account, recovery or E2E authority;
- repaired RecoveryRecord access with distinct RecoveryRoot-derived read/write capabilities and an opaque locator, while explicitly declaring AccountID/recovery-attempt exposure during actual RecoveryRequest mailbox fan-out;
- added ADR-0138, the sealed-sender profile, D-160, R-290..R-295, T-100..T-101 and design-only Set-1 evidence;
- design-only bounded/structural checks pass, including 216 metadata traces / 12 roles / 0 violations; no TLC, Rust, wasm/native runtime or product engineering was run;
- architecture validator reports `design_open=0`, all 23 verification gates remain open, and `engineering_authorized=false`;
- this checkpoint intentionally stops before Set 2: whole-repository ambiguity/traceability/adversarial closure and the definitive engineering handoff.

## 2026-09-26 16:52 PHT — ADR-0137 security-equivalence evidence pass

- upgraded the ACS/TLA cross-check from one-way trace replay to bounded **bidirectional accepted-set equality**: 66,816 freeze-resolution candidates, zero table-only or TLA-only acceptances, plus explicit freeze/fork negatives;
- strengthened V-001 relationship binding with a public-ingress structural verifier and new established-session, persisted/reloaded-state and ambiguous-credential negative selftests; the structural evidence passes, while fresh Rust execution remains pending because this runner has no Rust toolchain;
- made W0 auth-layer metadata frequencies exact and mutation-tested, added 216-flow trace coverage and executable human/machine observer-matrix drift detection;
- split Privacy Pass issuance evidence into fresh/distinct, repeated nontrivial `r=2`, `r=1`, direct-sign and actual CSPRNG-path controls; every intended regression is caught;
- added provider negative-capability conformance checks covering key authority, recovery-authority laundering, directory/ACS type separation, IntroGate minting and role-colocation union semantics;
- the pinned TLC JAR was unavailable, so current-tree TLC was not freshly rerun; historical committed TLC results were left intact rather than overwritten;
- this is verification evidence, not ADR-0117 independent approval of ADR-0137. No gate was self-passed and engineering remains unauthorized.

## 2026-09-26 14:32 PHT — security invariants and core-boundary hardening (ADR-0137)

- made `spec/protocol/account-control-transition-policy.json` the machine-readable ACS authorization source; selective safety-freeze restoration now requires a parent device majority, self-challenge by every restored controller, and a child that regains voting majority;
- made inbound 1:1 relationship context non-optional in the V-001 prototype API and removed the unpinned decrypt path;
- added `METADATA_OBSERVER_MATRIX.md`, authentication-layer `device_auth` correlators and matching W0 trace coverage;
- defined W0 referral issuance unlinkability precisely and added a repeated-nontrivial-blinding-factor negative control;
- added provider/subsystem negative-capability contracts and `SECURITY_INVARIANTS.md`;
- added D-159, R-285..R-289 and T-095..T-099;
- **did not run point 6 / the cross-model equivalence pass**; its complete next-agent brief is `verification/reviews/BRIEF-2026-09-26-security-equivalence-pass.md`;
- design-side bounded ACS/metadata/privacy/abuse checks pass; TLC/cross-model evidence was not regenerated and Rust/wasm tooling was unavailable; engineering remains unauthorized.

## 2026-09-26 PHT — core_kernel independent-review remediation (ADR-0136)

- imported gpt-5.6-sol's core_kernel review (`checkpoint/20260926-0043`): all 7 items rejected, 9 findings (3 blockers);
- **F-1** any live controller vetoes recovery regardless of method count (TLA `veto_any` passes; `mut_method_count` caught);
- **F-2/F-3** device-only lift, threshold-disabling quarantine freezes, freeze resolution counts challenge signatures, lift rule state-derived; `acs_tla_crosscheck.py` replays every AccountControl trace through the §4.1 table;
- **F-4/F-9** responder binds IK_A to exactly one active committed DeviceCredential before any secret-key operation (session rule K12; V-001 `verify_initiator` + 11 vectors checked by the Python implementation; V-003 `pass-forged-initiator` 9.7M states, K12 gap reproduced); ADR-0135 §7 composed authentication argument; V-001 reopened pending re-review;
- **F-5** `stable_device_correlator` declared for KeyMaterialProvider, mailbox-class Homes (sender IK in every envelope, found while fixing) and push provider; A-054 opened;
- **F-6/F-7** RFC 9578 type 0x0002 with 48-byte-salt PSS and id-RSASSA-PSS SPKI key id; RFC 9474/9578 KATs; blind issuance and issuer-transcript test;
- **F-8** explicit continuity-bundle normative manifest with `check-manifest` and drill D7 (offline reconstruction);
- `make verify` passes; engineering remains unauthorized.

## 2026-09-25 11:54 PHT — verification lifecycle hardened for one-way execution

- accepted ADR-0134: design closure, repo-local pre-engineering evidence, post-scope implementation evidence and genuinely external evidence are now explicit phases;
- eliminated the verification chicken-and-egg ambiguity: non-production feasibility prototypes under `verification/` are permitted, but evidence requiring the real blocked implementation belongs to pre-release;
- added explicit `feasibility_criteria` for V-004/V-008/V-009/V-011/V-013/V-014/V-019, so `core_kernel` needs only proof that frozen W0 interfaces can carry later waves, not full later-wave gate passage;
- promoted hidden V-* obligations from stale `remaining` notes into canonical criteria and removed free-text remaining lists;
- strengthened the validator: exact criterion matching, independence required for pre-engineering passage, and explicit feasibility criteria required for interface-impact gates;
- added `verification/CLAUDE_OPUS_5_5_HANDOFF.md`: the verification executor must exhaust repo-local evidence before one batched review queue, preventing agent-to-agent ping-pong;
- no engineering/environment verification was run in this pass; architecture validator and document/link consistency checks pass; engineering remains unauthorized.

## 2026-09-25 08:59 PHT — blocking architecture design queue closed

- accepted ADR-0131..ADR-0133 and resolved A-024..A-028, A-032, A-035, A-045..A-047 plus new A-048..A-053 findings; **open blocking design items = 0**;
- pinned core security decisions: dual PQXDH credential binding, exact replay ledger, AES-256-GCM-SIV, explicit v1 ratchet-header exposure, verifier-local recovery activation, incarnation-bound reductions, reciprocal first-contact identity binding, and version-pinned PQ/T HPKE;
- froze W0 referral Privacy Pass profile, participant-isolated group-call SFrame key distribution, remote-mini-app egress semantics and bilateral 1:1 plaintext-egress consent;
- froze Home API v1/CDDL/error registry, ProviderCapabilities JSON Schema and Rekor/C2SP-style release transparency; W0 conformance suites are specified;
- phase-1 executable verification passed with 347,316 bounded/adversarial cases; full `make verify` could not complete TLC because the isolated runner could not download the pinned TLC dependency; no gate was waived or auto-passed;
- engineering remains unauthorized pending V-* proof/review criteria.

## 2026-09-24 23:30 PHT — architecture review R1–R4 applied

- four independent architecture reviews (ADR-0117 records in `verification/reviews/`) applied as ADR-0126..ADR-0130;
- ledgers: R-200..R-277, T-050..T-089, A-030..A-036 and A-045..A-047, D-148..D-152; new gate V-023 (ClientHost update lifecycle);
- `machine/conformance_suites.json` registers every `conformance:<suite>` target; public release gates gain `applies_to`, `criteria` and `independence`, and planned releases are declared in the contract; the validator enforces both;
- V-005: 619 W0 vectors (ADR-0126 objects included) agree across the Rust and Node codecs and both CDDL tools;
- the RELEASE_WAVES §3 scope table is generated from the ledger; stale text on crypto (PQXDH + Double Ratchet), recovery default and onboarding corrected;
- `engineering_authorized=false`, all scopes unauthorized.

## 2026-09-24 02:29 PHT — independent hardening review (gaps, blind spots, weak spots)

- preserved the complete 09:20 current tree under `history/20260923-0920/`;
- added `HARDENING_REVIEW_20260924.md` with findings F-01..F-17 and their fixes;
- **fixed a circular engineering lock:** gates are two-phase (pre-engineering / pre-release) with independence levels, and engineering unlock is scope-granular across waves W0..W4 (`RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md`, ADR-0108/0109). Nothing is authorized;
- **onboarding and 0M:** Home tiers T0..T4 with a vendor-neutral sponsored starter mailbox as the first-run path from invites; vendor monoculture declared a 0M risk; second non-cloud reference provider required (ADR-0102, V-020, PR-013);
- **endpoint threats:** coercive/proximate adversaries, non-silent device linking, and a platform leakage matrix covering backups, snapshots, keyboards, spellcheck, extensions and notifications (ADR-0103, V-021);
- **honesty fixes:** PQ status is per conversation type (v1 groups are classical) with a ReInit path and objective adoption triggers (ADR-0107, V-019); recovery is informed-off with a ContinuityAssessment (ADR-0106) plus 1,620 bounded continuity cases;
- **lifecycles:** decentralized vulnerability response without a kill switch (ADR-0104, PR-012); account retirement/deletion/legacy (ADR-0105); public-surface illegal-content process (PR-014);
- added `machine/requirement_traceability.json` (all 182 requirements traced) and `machine/threat_register.jsonl` (T-001..T-040); validator guards enforce gate schema, scopes, traceability, threat references and the no-PQ-group-overclaim rule;
- added V-018..V-021, PR-012..PR-014, R-161..R-182, D-124..D-131, A-016..A-022 (resolved); R-104 superseded by R-176;
- `design_open=0`, `verification_open=21`, `engineering_authorized=false`, all scopes unauthorized.

## 2026-09-23 09:20 PHT — phase-1 architecture verification evidence

- preserved the complete 08:21 current tree under `history/20260923-0821/`;
- added a TLA+ `AccountControlState` model/configuration and transition regression vectors without claiming TLC execution;
- added bounded authority/state/convergence models covering V-002/V-004/V-008/V-009/V-011/V-016;
- added bounded bridge/archive/metadata models for V-013/V-014/V-015 and an offline continuity dry run for V-017;
- added two independently written Python/Node.js deterministic-CBOR foundation encoders with 14 agreeing fixtures for V-005 groundwork;
- executed 7,772 bounded/adversarial cases plus the CBOR and continuity checks with no modeled invariant violation;
- documented the V-005 gap: per-object CDDL/numeric-field/domain-separation registries still need to be frozen before that gate can pass;
- added standards/runtime feasibility reconnaissance for V-001/V-006/V-007/V-010/V-012;
- kept every V-001..V-017 gate open and `engineering_authorized=false`; evidence is not gate passage.

## 2026-09-23 07:56 PHT — 0M / permissionless services / bridges / escape hardening

- added **0M** as the seventh canonical OM meaning: zero parties have total control;
- made ServiceID creation local/permissionless with optional replaceable hosting, discovery and catalogs rather than a BotFather-style root issuer;
- replaced a human-vs-bot cognitive distinction with authority-based authorship and scoped `RepresentationGrant` for autonomous personal agents;
- resolved A-011 with typed BridgePrincipal, bridge-attested foreign provenance, explicit E2EE termination, fidelity mapping and loop lineage;
- resolved A-012 with public `om-archive-v1`, history/authority separation and provenance-safe foreign imports;
- added V-013/V-014 and expanded V-011;
- preserved the complete 07:18 tree under `history/20260923-0718/`;
- engineering remains unauthorized.

## 2026-09-23 07:18 PHT — Extension ecosystem / bots / expressive-media hardening

- resolved A-001/A-002/A-003/A-004/A-009 at architecture-design level;
- froze bounded inert WebP expressive-media profiles and self-contained conversation rendering;
- added portable immutable ContentPack releases, update lineage, provenance/fork semantics and optional entitlement proofs while keeping commerce external;
- added typed ServicePrincipal/ServiceID + ServiceInstallation architecture for bots, agents and local/remote LLMs;
- generalized ConversationEvent authorship to typed PrincipalRef + authenticated endpoint rather than forcing automation into human AccountIDs;
- froze capability-sandboxed WebAssembly Component Model/WIT local plugins plus isolated web apps and anti-fragmentation rules;
- added V-010..V-012 so plugin sandboxing, service authority/automation and media/pack parser safety remain verification-blocking;
- engineering remains unauthorized.

# 2026-09-22 23:02 PHT — architecture hardening / anti-capture checkpoint

- superseded the 14:34 engineering transition; returned phase to architecture hardening / pre-engineering;
- added canonical project philosophy/anti-capture constitution;
- selected layered licensing/contribution direction: MPL core, AGPL reference network services, Apache normative protocol/conformance artifacts, CC BY-SA documentation, DCO/inbound-equals-outbound and no ordinary broad copyright assignment;
- defined SeedLife/lonunjie as initial steward, with founder-only S0 custody accepted until trustworthy maintainers emerge and succession rails prepared now;
- made asynchronous handshake/MLS key-material publication a first-class provider/state-machine boundary;
- added one-to-one multi-device session management above the cryptographic ratchet;
- added MLS same-epoch Commit ordering and atomic OM group-policy/MLS binding requirements;
- added catastrophic RelaySet reachability recovery and stable BlobID/mutable BlobLocationRecord repair;
- added unified clock/time/expiry semantics;
- added self-hosted ClientHost update/deployment lifecycle;
- canonicalized AccountID as random 256-bit stable data, AccountControlState terminology, and one current ProviderCapabilities schema;
- added machine repository contract, architecture map/file registry/stewardship registry and executable drift validator;
- added ADR-0069 onward and new requirements/open questions/protocol logical schemas;
- preserved the complete 14:34 checkpoint under `history/20260922-1434/`.

# 2026-09-22 13:42 PHT — shared UI / OwnMessenger design checkpoint

- Added one shared `om-ui` architecture across PWA/iOS/Android/Desktop official clients.
- Added adaptive Compact/Medium/Expanded/Wide layout system and Chats/Calls/People IA.
- Added complete onboarding/discovery/share-contact/message-request/call/security/recovery/device/OM Home UX.
- Added semantic MotionSystem and perceived-performance targets.
- Added data-only theme/font architecture with CSP/Trusted Types hardening and theme-proof security semantics.
- Added shared accessibility/input release gates and PlatformAdapter capability contract.
- Added ADR-0051 through ADR-0058, design seed artifacts and current UI references.

# Changelog — 2026-09-21 master snapshot

## 2026-09-21 21:32 PHT — continuity / trust / personal-bootstrap checkpoint

- added AccountControlState, two-stage revocation, controller-promotion safeguards and head gossip;
- made recovery optional/off-by-default and separated identity/history/provider recovery;
- made user-owned Cloudflare + workers.dev the initial personal bootstrap model;
- reduced no-payment Cloudflare core to Worker + SQLite DO; R2 optional;
- added signed ContactCapsule Share Contact flow;
- added update/supply-chain trust, privacy profiles, notification policy, backup anti-rollback, retention and extensibility design;
- added ADR-0026..0042, logical schemas, requirements/open questions and current research references.

## 2026-09-21 10:08 PHT — Discovery Fabric / resilience checkpoint

- Replaced the implicit global-looking username model with an explicit Resolver + namespaced DirectoryProvider architecture.
- Added `ContactDescriptor` as the common output of directory, domain, QR/link, contact-card and LAN discovery.
- Added optional OHTTP/ODoH-inspired oblivious directory lookup.
- Added revocable/scoped Invite design and explicit offline-revocation limits.
- Added public `IntroductionServiceDescriptor`, short-lived `IntroductionTicket`, and IntroGate anti-spam/DDoS boundary.
- Added first-class multi-relay `RelaySet`, distinct capability per relay, automatic failover and optional redundant delivery.
- Added privacy-preserving rotating LAN rendezvous and offline-local-mode direction.
- Added modular censorship/network-resilience architecture with pluggable transports; explicitly no uncensorability guarantee.
- Added ADR-0019 through ADR-0025 and five new logical protocol schemas.
- Preserved prior 08:01 PHT checkpoint under `history/20260921-0801/`.

This is a design changelog, not a software release changelog.

## Philosophy and governance

The architecture now explicitly rejects the idea that safety should depend on a permanently benevolent universal platform operator. OM still permits authorities, but each authority is deliberately narrow. Users control their own relationships; group administrators control their own groups; relays control their own service; directories control their own namespace; media providers control media transport allocation; none of those powers should compose into universal content or identity control.

A recurring review question is now:

> **Where did authority go?**

Every new component must answer that question and show that it does not silently re-centralize OM.

## Cryptography

Crypto agility is upgraded from a library abstraction into a protocol property. OM negotiates approved, versioned CryptoProfiles and records downgrade floors. Account continuity is no longer allowed to depend on a particular signature/KEM family. PQ/hybrid support is preferred, but draft or experimental suites remain explicitly replaceable.

## Relay and metadata

AccountID is never a message-routing address. Accepted relationships receive random opaque delivery capabilities that can rotate. Per-destination transport wrappers should prevent easy cross-relay correlation of identical group ciphertext.

## Storage

Delivery queue, local database, hot sync, attachment blobs, cold archive, and recovery are separate storage classes. R2 is an example BlobStore, not “the OM database.”

## Calls

The old “WebRTC later” note is replaced by a complete media architecture: encrypted signaling through OM, SFrame above WebRTC/SRTP, adaptive LAN/P2P/TURN/SFU routing, strict no-silent-privacy-downgrade behavior, and provider-independent `MediaProvider`/`RoutePolicy` interfaces.

## Cloudflare

Cloudflare is documented as a strong zero/low-friction reference backend:

- Workers/Durable Objects: possible relay implementation;
- R2: possible encrypted blob store;
- Realtime STUN/TURN/SFU: possible call connectivity/media provider.

OM core does not branch on “Cloudflare.” Provider quotas/pricing are discovered/configured operationally and must not become wire semantics.

## Carrier messaging

SMS/MMS/RCS remain architectural adapters but are removed from first implementation scope. Store/carrier approvals must not block OM-native messaging or calls.

## 2026-09-22 07:34 PHT — Operatorless core / client ecosystem checkpoint

- Made the operatorless nature of OM explicit: no mandatory OM-operated runtime service.
- Added PWA-first/not-PWA-only client strategy and shared portable OM Core direction.
- Added operatorless provisioning and Deploy-to-Cloudflare/template path.
- Added local EvidencePackage export and removed any architectural requirement for a central AbuseDesk.
- Split protocol/project/deployment/provider/distribution legal/operational roles.
- Added optional convenience-provider/business model without protocol privilege.
- Added Creator-Disappearance Gate.
- Added ADR-0043 through ADR-0050 and three new logical schemas.

## 2026-09-22 14:34 PHT — Engineering handoff / final design-gap checkpoint

- moved phase from architecture consolidation to architecture candidate + engineering/adversarial validation;
- added engineering start/handoff/repository documents;
- added ClientHost/DeviceVault/PWA migration architecture;
- added multi-IdentityProfile isolation now, visible multi-account switching later;
- added semantic RichTextV1 and hostile-content/link-preview safety design;
- froze durable-control-signature vs message-deniability direction;
- added LocalDataClass and privacy-safe diagnostics;
- selected deterministic CBOR direction for canonical signed/wire objects;
- made AccountControlState TLA+ model a production implementation gate;
- added production crypto integration gate and current security/crypto re-audit;
- required light/dark/Auto for all themes and optional distinct profile theme suggestions;
- added ADR-0059..0068 and new logical schemas;
- preserved 13:42 checkpoint under `history/20260922-1342/`.

## 2026-09-23 05:45 PHT

- resolved former Q-001..Q-061 architectural choices and replaced generic open-question tracking with typed resolution/design/verification/release/deferred ledgers;
- removed country-specific canonical legal gating; adopted jurisdiction-neutral role-scoped operational/legal boundaries;
- strengthened standard-license warranty/liability and downstream-operator separation without field-of-use restrictions;
- made the six meanings of OM canonical in `NAMING.md` and project philosophy;
- added pre-engineering architecture queue for expressive media/stickers/GIF-like animation, portable external content packs, creator-commerce boundaries, bots/LLMs, communities/spaces/rooms, broadcast channels, roles/topics/plugins/bridges and first-release messenger baseline;
- added ADR-0079..0083 and new machine requirements/decisions;
- preserved the 2026-09-22 23:02 checkpoint under `history/20260922-2302/`.

## 2026-09-23 06:15 PHT — Messenger baseline + Spaces/Rooms/Communities hardening

- froze ordinary first-release messenger semantics and separated shared protocol state from local/account-private UX;
- unified interactive private groups/Rooms on ConversationID;
- defined Spaces/Communities as independent-object containers with bilateral links and explicit authority-parent delegation;
- selected capability grants + restrictions + delegation ceilings and no protocol-required magical owner/Admin bypass;
- selected layered replies/threads/Topics;
- separated private announcement Rooms from signed public Publications;
- resolved A-005/A-006/A-007/A-008/A-010 and added V-008 authority-model plus V-009 baseline-event convergence verification;
- added blocking A-012 import/export escape, A-013 metadata threat model, A-014 decentralized abuse/moderation hardening and A-015 protocol longevity so the broader hardening agenda remains machine-visible;
- preserved the complete 05:45 current tree under `history/20260923-0545/`;
- engineering remains unauthorized.

## 2026-09-23 08:21 PHT — metadata / decentralized safety / 0M longevity hardening

- resolved A-013 with a dedicated metadata threat model: canonical IDs remain above provider routing; private delivery uses scoped opaque capabilities/randomized outer envelopes; exposure is declared per role/path; stronger anonymity/padding remains explicit policy;
- resolved A-014 with layered user/Room/Space/provider enforcement, selective evidence, optional signed SafetyAdvisories, labeler-scoped pseudonymous subject references and no universal moderator/reputation/master blocklist;
- resolved A-015 with Protocol Continuity Bundles, immutable registry meanings, explicit generation/fork lineage, crypto/project/provider failure migration and dominant-client/extension anti-capture rules;
- added `METADATA_THREAT_MODEL.md`, `DECENTRALIZED_ABUSE_MODERATION.md`, `PROTOCOL_LONGEVITY_AND_0M_CONTINUITY.md` and supporting logical schemas/research references;
- added ADR-0098..ADR-0101, decisions D-120..D-123, requirements R-146..R-160 and verification gates V-015..V-017;
- closed the current A-001..A-015 design queue while keeping engineering unauthorized pending all blocking verification gates;
- preserved the complete 07:56 tree under `history/20260923-0756/`.

## 2026-09-29 Run 7 — ADR-0165 protocol evolution and agent guardrails

- froze immutable published protocol/profile/extension meaning and explicit evolution change classes;
- made profile negotiation security_generation-first with deterministic equal-generation tie-breaks;
- fixed extension version/criticality evolution rules and prohibited logical-schema expansion of frozen W0 wire;
- added machine protocol-evolution policy, validator, 35-case bounded sanity harness and conformance-suite entry;
- updated engineering/agent handoffs with explicit forbidden shortcuts and change-control steps;
- engineering remains unauthorized.
