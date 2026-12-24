# OM web 0.4.1 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

These notes are written ahead of the release. Nothing has been signed or published as 0.4.1 yet. It goes with delivery service (relay) release 0.6.0. It also works with 0.5.0, but a Beacon on 0.5.0 cannot serve a second device until its owner updates it (Settings, Your Beacon).

## What changed since 0.4.0

### Setting up your own

- The setup button now says **Continue to Cloudflare**, with Google or Apple named under it. The heading is **Let's set up your Beacon**, and **What is a Beacon?** under it opens a short explanation with a link to [`HOW_OM_WORKS.md`](../HOW_OM_WORKS.md).
- Someone who came by an invitation or a group link and reaches setup sees these same words, and is still told who invited them. A guest still chats first.
- **You already use OM:** when the sign-in finds an OM Beacon already in the Cloudflare account, nothing is made. The person can add this device to the OM they use (the code and six digits), get it back if the other device is lost, or start a separate one. An added device uses the same Beacon, with no further sign-in. A guest is told that their new OM on this device cannot be added to the other one as it is.
- **I already use OM**, on the first setup page: scan or type the code from your other device, compare the six digits, and the new device uses your Beacon. No sign-in, and nothing to set up. The device you set your Beacon up on is the one that has to approve. Update OM on that device first: an older app adds the new device without letting it into the Beacon.
- **Removing a device** also ends its use of your Beacon, once the device you set the Beacon up on is online.
- **Reloading on the way to your own setup:** an invited person who chose it is no longer shown the Join screen again after a reload.
- **Setting up your own from an invitation:** someone who chose this instead of joining now finishes it after the Cloudflare sign-in, instead of landing back on the Join screen.

### Typed words are kept

- **Changing your delivery service** restarts the app in place. Words typed just before are still in the message box afterwards.
- **A send that finishes after you switched chats and came back** no longer empties newer words from the box.
- **When an open chat turns out to be a group**, you can go on typing in the group's message box.
- **Channels:** words typed while a post or an edit is being sent stay in the box, and an edit stays open.
- **Locking:** words typed while OM is saving your drafts to lock are saved too, unless saving keeps failing.
