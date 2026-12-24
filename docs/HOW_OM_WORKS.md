# How OM works

OM is in beta. It has **not been independently audited, and we make no security claims**.

## What a Beacon is

Phones are not always on. When a friend writes to you, something has to hold the message until your device picks it up. In OM that is your **Beacon**: a small service that runs in your own free Cloudflare account. Think of it as your own mailbox. Friends drop locked letters in, and your devices collect them.

It holds messages and files that are still locked, and a locked record you can use to get your account back. If you invite a friend, your Beacon can also hold their mail for a while, until they set up their own.

## What stays on your devices

Your chats, your contacts and the keys that open your messages are on your devices. A message is locked before it leaves the sender and opened after it reaches you.

Getting your account back uses a passkey or a recovery key. A passkey that your phone or browser syncs is also kept by that company.

## What Cloudflare can see

Cloudflare runs your Beacon. It cannot read your private messages. It can see that things arrive and are collected, when, how big they are and which internet address they come from, so it may work out who writes to whom. It can also stop or delete your Beacon. Whoever gets into your Cloudflare account can change your Beacon, so protect that account well.

Not everything is private: a **channel** you publish is public, and anyone with its link can read it, Cloudflare included.

If you turn on notifications, your phone or browser maker's notification service learns when your device is woken, not what was written.

## What OM's makers can and cannot do

We do not own your Beacon, we have no login to your Cloudflare account and we have no key to your messages. We run no service that keeps your messages.

We do make the app and the Beacon's program. That means trust is needed:

- The app you use comes from whoever serves it. A bad or tampered version could betray you. The code is public and releases are signed, but nobody independent has checked it yet.
- While the app sets up or updates your Beacon, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. The steps pass through OM's website for that minute. OM then hands the permission back.

There is no remote off switch.

## The technical documents

- [Blueprint](overview/BLUEPRINT.md): the whole design on a few pages.
- [System architecture](overview/SYSTEM_ARCHITECTURE.md): how the parts fit together.

These describe the design. Not all of it is built yet.
