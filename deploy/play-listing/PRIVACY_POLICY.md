# OM privacy policy (draft, not yet in force)

*Draft. The developer named on the store page must read it, fill in the two blanks and remove this line before it is linked from
Google Play.*

OM is an open-source messenger, a SeedLife project, published on Google Play by **[developer name as shown on Play]**.
Contact: **[developer email]**, or [an issue on GitHub](https://github.com/lonunjie/om/issues) (public, so put nothing private there).

OM is in beta. It has not been independently audited, and we make no security claims.

## In short

We run no service that holds your messages, we have no key that opens them, and the app has no ads, analytics or tracking. It
sends us no crash reports.

## What stays on your device

Your chats, contacts, profile and the keys that open your messages. Android's own cloud backup and device transfer are switched
off for OM.

## What leaves your device

Everything OM sends travels over encrypted connections. A Beacon keeps a waiting message only for a limited time, until the
devices it is for collect it.

- **Messages and files** are encrypted on your device and can be opened only by the people they are for. They wait at a **Beacon**,
  a small service in the Cloudflare account of whoever set it up: yours, or the friend's who invited you until you set up your own.
  A backup you turn on is sealed the same way.
- **What a Beacon and Cloudflare can see:** that things arrive and are collected, when, how big they are and which internet address
  they come from, so they may work out who writes to whom. They cannot read private messages.
- **Channels are public.** Anyone with a channel's link can read it, Cloudflare included.
- **Calls** go straight between devices where they can, so the people in a call, and the services your Beacon names to help connect
  it, see your internet address.
- **Optional features you switch on**, such as read receipts, "last seen" and finding each other on the same Wi-Fi, tell the people
  you chose what their names say. For "last seen", your Beacon keeps the last time, rounded to five minutes.
- **Signing in to Cloudflare** to set up or update a Beacon passes through OM's website, `om.lonunjie.org`, which forwards the
  setup steps and stores and logs none of them. That website also serves the Beacon's program. Like any website, its host
  (Cloudflare) handles your internet address under its own terms. Cloudflare, Google or Apple handle the sign-in under theirs.
- **Reporting a problem or a person** opens GitHub in your browser. Nothing is sent until you send it, and nothing from your chats
  is added for you.

## Permissions

Each is asked only when you use what needs it.

| Permission | Used for |
|---|---|
| Camera | video calls, photos and video messages, scanning a code |
| Microphone | calls and voice messages |
| Location | sharing where you are with a chat you choose, when you press it. Never in the background |
| Notifications | message alerts you turned on. The app keeps a connection to your Beacon; no push service is used, and the alert holds no name or message |

The app shows its pages with Android's System WebView, a part of your phone that Google provides under its own policy.

## Deleting your profile

In OM, open **Settings**, your profile, **Delete this profile**. This closes it for good: your chats and keys are removed from the
device, your invitations and address stop working and what waits for you at your Beacon is removed. People you talked with keep
their own copies. The Beacon stays in your Cloudflare account, where you can delete it. Uninstalling the app removes its data from
the phone but does not close the profile.

If you no longer have the app: delete the Beacon (Workers) in your Cloudflare account, which removes what it held. We hold no
account for you that we could delete. Write to the contact above if you need help.

## Changes

Changes are made to this page, and its history is public in the OM repository.
