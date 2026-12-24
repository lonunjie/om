# OM web 0.4.1 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

These notes are written ahead of the release. Nothing has been signed or published as 0.4.1 yet. It goes with delivery service (relay) release 0.5.0, which is unchanged.

## What changed since 0.4.0

### Setting up your own

- The setup button now says **Continue to Cloudflare**, with Google or Apple named under it. The heading is **Let's set up your Beacon**, and **What is a Beacon?** under it opens a short explanation with a link to [`HOW_OM_WORKS.md`](../HOW_OM_WORKS.md).
- Someone who came by an invitation or a group link sees the same words as before until they choose to set up their own.
- **Setting up your own from an invitation:** someone who chose this instead of joining now finishes it after the Cloudflare sign-in, instead of landing back on the Join screen.

### Typed words are kept

- **Changing your delivery service** restarts the app in place. Words typed just before are still in the message box afterwards.
- **A send that finishes after you switched chats and came back** no longer empties newer words from the box.
- **When an open chat turns out to be a group**, you can go on typing in the group's message box.
- **Channels:** words typed while a post or an edit is being sent stay in the box, and an edit stays open.
- **Locking:** words typed while OM is saving your drafts to lock are saved too, unless saving keeps failing.
