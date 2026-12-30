# OM privacy policy

In force from 30 December 2026.

OM is an open-source messenger, a SeedLife project, published on Google Play by **Majal Mirasol**.
Contact: [hi@omchat.app](mailto:hi@omchat.app), or [an issue on GitHub](https://github.com/lonunjie/om/issues) (public, so put nothing private there).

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

- **Your profile name and picture** go, encrypted, to the people you chat with.
- **Messages and files** are encrypted on your device and can be opened only by the people they are for. They wait at a **Beacon**,
  a small service in the Cloudflare account of whoever set it up: yours, or the friend's who invited you until you set up your own.
  A backup you turn on is sealed the same way. A waiting message is kept for 7 days unless it is set otherwise, never more than 14.
- **What a Beacon and Cloudflare can see:** that things arrive and are collected, when, how big they are and which internet address
  they come from, so they may work out who writes to whom. They cannot read private messages.
- **Channels are public.** Anyone with a channel's link can read it, Cloudflare included.
- **Calls** are encrypted end to end. They go straight between devices where they can, so the people in a call see your internet
  address. To find that route, the app asks Cloudflare's address lookup server (STUN), so Cloudflare sees your internet address
  too. When help for calls is set up on a Beacon, calls that cannot go straight, and group calls, can pass through Cloudflare's
  call service in that Beacon owner's account. It forwards them and cannot hear or see them.
- **Optional features you switch on**, such as read receipts, "last seen" and finding each other on the same Wi-Fi, tell the people
  you chose what their names say. For "last seen", your Beacon keeps the last time, rounded to five minutes, and stops
  telling it after 30 days.
- **Signing in to Cloudflare** to set up or update a Beacon passes through OM's website, `omchat.app`, which forwards the
  setup steps and stores and logs none of them. That website also serves the Beacon's program. Like any website, its host
  (Cloudflare) handles your internet address under its own terms. Cloudflare, Google or Apple handle the sign-in under theirs.
- **Reporting a problem or a person** opens GitHub in your browser. The link fills in the app version and device type, which you can change. Nothing is sent until
  you send it, and nothing from your chats is added for you.

## Files in your own storage

You can choose to keep copies of files in storage of your own: your Beacon, S3 storage or a NAS, or Google Drive. It is off
unless you turn it on. All of them work the same way; what differs is below.

- **Sealed:** files are encrypted on your device before they leave it, and the storage service never gets a key. Only your
  devices can open the stored copies, or someone with your recovery key (or the files code OM shows you instead).
- **Pieces, not files:** a file over 16 MB is stored as several pieces, and each of your devices adds a sealed list of the
  files. Small files are not joined together.
- **What the service can see:** your account, how many objects there are, how big each one is, when they are written and
  your internet address. It cannot see what is in them or your file names.
- **Where it goes:** your device talks to your storage directly. None of it reaches us, so we cannot read, sell or share it,
  use it for ads or train AI on it.
- **Never stored:** view-once files and files with a disappearing timer.
- **Removing:** when you remove a file from your storage, or delete its message, OM deletes the stored copies the next time it
  can reach each place. Removing a place, or turning storage off, leaves the sealed files there until you delete them.

### Your Beacon

Files are kept in R2, Cloudflare's file storage, in your own Cloudflare account. Your Beacon, the small program there, passes
them in and out. Unlike waiting messages, they stay until you remove them.

### S3 storage or a NAS

The keys you enter stay on your device. The sealed list records only where the storage is.

### Google Drive

- **What OM can reach:** only the files OM itself creates there (Google's `drive.file` permission), in a folder named
  "OM storage". It cannot see the rest of your Drive.
- **What OM reads:** Google's ID number for your account, to tell your Drive apart from another. Not your name or email
  address.
- **Signing in:** Google gives the app a key that lasts one hour. The app keeps it in memory only and forgets it when you
  close the app.
- **Taking back permission:** remove OM in your [Google Account](https://support.google.com/accounts/answer/13533235).

OM's use of information received from Google APIs follows the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including its
Limited Use requirements.

## What we receive and keep

The app sends us nothing about you by itself. If you email us, we get your address and what you wrote, in an email inbox hosted by
Google. We keep it only as long as needed to answer you and fix the problem, and delete it when you ask. A problem you report on
GitHub is public and stays under GitHub's terms until you or we remove it. We do not sell or share your data.

## Age

You must be at least **13** to use OM, everywhere. Some countries set a higher age for a child to agree alone to a service
handling personal information. If you are under the age for your country, use OM only with a parent's or guardian's
permission.

| Age | Countries |
|---|---|
| 14 | Austria, Bulgaria, China, Cyprus, Italy, Lithuania, South Korea, Spain |
| 15 | Czechia, France, Greece, Japan, Slovenia |
| 16 | Croatia, Germany, Hungary, Ireland, Liechtenstein, Luxembourg, Malta, Netherlands, Poland, Romania, Slovakia |
| 18 | India, Indonesia, Nigeria, Saudi Arabia, South Africa, United Arab Emirates |

This is our best understanding and not legal advice. Where your country's law asks for a higher age or for something more, the
law applies. OM is not made for children under 13. If you believe a child under 13 is using it, write to us.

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
their own copies. The Beacon stays in your Cloudflare account, where you can delete it. Files you kept in your own storage,
such as Google Drive, stay there, sealed, until you delete them. Uninstalling the app removes its data from
the phone but does not close the profile.

If you no longer have the app: delete the Beacon (Workers) in your Cloudflare account, which removes what it held. We hold no
account for you that we could delete. Write to the contact above if you need help.

## Changes

Changes are made to this page, and its history is public in the OM repository.
