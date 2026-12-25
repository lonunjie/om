// "What's new" (ADR-UIUX-0019 job 2): a few plain lines per version, written for people, not developers. Under Settings > Help and
// about, and nowhere else: release news is not put in front of anyone's chats (ADR-0360). Each release adds its version's lines here; a
// test fails when the version in package.json has none. The technical notes stay in docs/releases/.
export const WHATS_NEW: Readonly<Record<string, readonly string[]>> = {
  "0.4.1": [
    "New: group calls. Anyone who can send messages in a group can start one, others can join it, and each device in it has its own tile.",
    "Some networks still block calls, and a group call with more than 4 devices may not connect them all yet.",
    "Fixed: one member's clock could stop other people's edits, removed reactions or changed votes in a group from taking effect.",
    "Words you type are now kept in several cases where they could be lost, such as while OM locks or a channel post is being sent.",
    "Setup now says where the button goes, Continue to Cloudflare, and explains what a Beacon is.",
    "Setting up on a second device with the same Cloudflare account now says You already use OM, and offers to add the device instead of starting another OM.",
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
