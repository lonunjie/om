// "What's new" (ADR-UIUX-0019 job 2): a few plain lines per version, written for people, not developers. Under Settings > Help and
// about, and nowhere else: release news is not put in front of anyone's chats (ADR-0360). Each release adds its version's lines here; a
// test fails when the version in package.json has none. The technical notes stay in docs/releases/.
export const WHATS_NEW: Readonly<Record<string, readonly string[]>> = {
  "0.4.2": [
    "OM has moved to omchat.app. Set it up again there; nothing is carried over from the old address.",
    "Settings pages are shorter, with more on second screens, and your QR code has its own screen and card.",
  ],
  "0.4.1": [
    "New: pin a chat, mark it unread, star messages and sort chats into folders. These stay on this device only.",
    "New: notes to self, below your chats. They stay on this device only and are not backed up.",
    "New: ✓✓ shows that the other person's device has your message.",
    "New: see when someone in a one-to-one chat is online or was last seen. It is off until you turn it on, and works both ways. It needs an updated Beacon.",
    "New: read receipts for one-to-one chats. They are off until you turn them on, and you see others' only while you send yours.",
    "With a Beacon that has not been updated, these receipts can wait until the next message you send that person.",
    "On an iPhone or iPad, OM on your home screen now asks Already set up in Safari? and helps you add it as a device.",
    "New: a group where someone mentioned you shows @ in the chat list, and you can pick a chat wallpaper.",
    "New: type @everyone in a group to call on everyone. In groups of more than 32 people, only admins can.",
    "New: a short sound for new messages. Turn it on or off under Settings, Notifications.",
    "New: GIFs play in the chat when you press Play, and you can paste one, or a picture, into a chat or group.",
    "New: view once. Send a photo, video or voice recording that can be opened a single time, in a chat or a group.",
    "New: share a contact. People can let their contacts pass their card on, under Settings, Privacy. It is off until they turn it on.",
    "New: video messages. Record up to a minute from the + menu of a chat or group, watch it, then send.",
    "New: Info on a message you sent in a one-to-one chat shows when it was sent and when this device got its receipts.",
    "If your Beacon gets unusually busy, OM says so and offers a move. Someone you block first is not told the new address.",
    "New: group calls. Anyone who can send messages in a group can start one, others can join it, and each device in it has its own tile.",
    "Some networks still block calls, and a group call with more than 4 devices may not connect them all yet.",
    "Fixed: one member's clock could stop other people's edits, removed reactions or changed votes in a group from taking effect.",
    "Words you type are now kept in several cases where they could be lost, such as while OM locks or a channel post is being sent.",
    "Setup now says where the button goes, Continue to Cloudflare, and explains what a Beacon is.",
    "Setting up on a second device with the same Cloudflare account now says You already use OM, and offers to add the device instead of starting another OM.",
    "New: Status. Send a short text to the people you pick. It is gone after a day.",
    "New: share your live location with one person for 15 minutes, 1 hour or 8 hours. It moves only while OM is on your screen, and needs an updated Beacon.",
    "New: on an Android phone, iPhone or iPad, open a shared place in your maps app.",
    "Photos are now made smaller before sending, which also removes where they were taken. Choose Send in full quality to send the file as it is.",
    "HEIC photos now open where your phone can read them.",
    "Settings are tidier, your photo at the top opens them or switches identity, and the box at the bottom now says Search.",
    "On Android, setup now offers to add OM to your home screen.",
  ],
  "0.4.0": [
    "Invite someone and they can start chatting before they set up anything of their own.",
    "Groups can share photos, files and voice notes, have links to join, and give admins more control.",
    "New: channels, where you post for anyone who has the link.",
    "Settings are easier to search, and alerts now sit in one place above your chats.",
    "You can update your own Beacon from the app.",
  ],
  "0.3.3": [
    "Setting up your own Beacon with the sign-in button now works on a brand-new account.",
    "OM gives back the permission it asked for as soon as setup is done.",
  ],
};

export const notesFor = (version: string): readonly string[] => WHATS_NEW[version] ?? [];
