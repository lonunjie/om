# OM web 0.2.0 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

This is the first update since 0.0.12. It brings everything built since 4 November that is ready for everyone.

## New

- **Find people by address.** If someone has a name@domain address, you can find them with "Find by address" on the first screen, and they can find you the same way.
- **Alerts while OM is closed.** Turn them on in Settings > Alerts. They work only if your delivery service offers them, and they are best effort: open OM to be sure you have everything.
- **Reply, react, edit and delete** in one-to-one chats. Edit and delete change the message for both of you.
- **Mentions and scheduled send** in chats. A scheduled message waits on this device and goes out at the time you picked while OM is open.
- **Search** over the chats on this device. The search index is kept encrypted.
- **Nicknames** for contacts, and a warning when two people show the same or look-alike names.
- **"I lost my devices."** A way back into your identity using your recovery kit, with your contacts reconnected in the same chats. You can also replace your recovery key.
- **Delete this identity.** Settings > Delete this identity closes it at your delivery service, tells your contacts the chat is closed and wipes it from this device. Not yet for an identity on more than one device.
- **Report** next to Block on a message request. It blocks the sender and opens a private report form.

## Fixed

- Blocking someone whose message request you had not answered now works.
- A contact could claim another contact's identity key, so messages could look like they came from the wrong person. Fixed.
- A chat no longer gets stuck after a very large number of skipped messages.
- An update waits until you finish a setup step or unsaved work.
- Many smaller fixes from reviews of recovery, sessions and the delivery service.

## Not in this release

Group chats (Rooms), calls, stickers and custom reactions are built but stay off. Group chats will come in a later release.
