# OM web 0.4.0 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

These notes are written ahead of the release. Nothing has been built, signed or published as 0.4.0 yet. It goes with delivery service (relay) release 0.5.0.

## What changed since 0.3.3

### Joining and first run

- **An invited person can chat first.** An invite now carries a single-use guest pass, so the person you invite starts chatting on your delivery service and finishes setting up their own soon after (ADR-0354). Your guests are listed in Settings, where you can remove them.
- **Setup is one button**, "Continue with Google or Apple". Other ways sit behind a quiet link.
- **A new invite adds its first user without asking**, for a day. The switch on the invite turns this off (ADR-0361).
- **Message requests** from your public address wait on their own page. Accept and Block can be undone for a few seconds, and Block takes one press (ADR-0360, ADR-0363).

### Groups

- **Send photos, files and voice notes**, forward text and show link previews (ADR-0368).
- **Run a group:** choose who can send, make admins and owners, choose what each admin and member may do, change the name and description, pin messages, remove a member's message, approve new people, and see recent changes (ADR-0366, ADR-0369).
- **Moderation:** block or pause a person, limit what they may do, and turn on slow mode (ADR-0371).
- **Group links**, which can be made and ended (ADR-0373). Someone new to OM who opens one still does the normal setup.
- **Invitations sent by an ordinary member now complete** (ADR-0372).
- **Disappearing messages** follow one timer for the group.
- **Groups can have up to 256 devices.** This was measured on a desktop computer, not on a phone.
- A group that two changes at the same moment had split comes back together, and the person in charge can hand the group over and leave (ADR-0367).

### Channels

- **New: channels** (ADR-0365). Post text that anyone with the link can read, edit a post or take it back, and follow other people's channels. A channel has its own account, and only the device that made it posts. Its posts are kept on your delivery service.

### Phone and screens

- **One-row message box** with everything else behind a plus, press and hold for a message's actions, swipe to reply, and a photo viewer in one-to-one chats.
- **Share to OM** from another app; you pick the chat and press send.
- **One alerts area** at the top of the chat list, one alert at a time (ADR-0359).
- **Settings are reorganised**, with a search for every setting, a choice of notification kinds, About, and a bug report you can read before you send it.
- **Optional profile photo**, sent only to your contacts inside your encrypted chats (ADR-0357).
- The screens say "group" (not "Room"), and there is a new mark and loading screen.

### Your delivery service

- **Update or repair it from the app** by signing in again (ADR-0358).
- **See today's free use.** As it runs out, less urgent work is held back first, so messages keep going longest (ADR-0356). Updating to delivery service 0.5.0 is needed for this and for guests and channels.

### Releases

- Each signed release is now also recorded on Sigstore's public log. Nobody independent monitors it yet.

## Known limits after recovering with a safety code

- If you recovered with the safety code alone, linking another device is refused for now (ADR-0374). Recovery that another of your devices also approved can link devices.
- After recovering, replace your safety code before adding a second main device.
- People in a group who never met you as a contact may wait for a group update until you are each other's contacts.

## Not in this release

Plugins and bridges are not built enough to ship and stay out (ADR-0345). Channels hold text only and give no alerts while OM is closed.
