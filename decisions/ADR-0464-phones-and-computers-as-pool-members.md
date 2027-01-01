# ADR-0464 — A person's own devices as places of the storage pool

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** operator (Majal, 2027-01-01: "phones and desktops are part of the whole pool which include cloud and
  s3-type storages ... let's build those too"). Accepted by operator delegation for the details below.
- **Scope:** `core_kernel`, `reference_client_ui`. No frozen object, Home API or provider call changes.
- **Builds on:** [ADR-0419](ADR-0419-the-storage-pool-file-list-and-keys.md) (decisions 5 and 6; "desktop and Android as
  pool members with selective sync" was left open), [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../docs/architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md),
  [`DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION.md`](../docs/architecture/client/DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION.md) sections 4 and 7.

## Decision

1. **Any linked device can be a place** once it has joined the pool: a phone, a computer (the web app), the Android app.
   **Keeping files on the device is on by default** (operator, 2027-01-01: "local is probably the safest location"), with
   an easy off switch per device. It reveals nothing to anyone. The pool itself stays off until turned on.
2. **Safe to leave on:**
   - The cap is a tenth of the storage free for the app, 5 GB at most; under 50 MB nothing is turned on; where the
     platform does not say, 500 MB.
   - Files are copied to the device only on a connection that costs nothing, unless the person allows mobile data. A
     phone whose platform does not say what it is on is treated as on mobile data.
   - Past the cap nothing is written and nothing is deleted to make room.
   - View-once, disappearing and deleted content never enter the pool (ADR-0419 decision 7), so never the device.
   - Everything, or only chosen files. A device drops its copy only when the person says so: a file unticked (and only
     when a store reached in the same pass holds it), the file removed, the switch turned off, or the device removed from
     the places. Removing or turning off what holds a file nowhere else asks first.
3. **When a device copy counts.** It is one of the two copies only when durable: the Android app's storage, or a browser
   that has granted persisted storage. Otherwise the place is listed as one that does not count, and the screen says so.
   This is checked again on every pass. The browser is asked to persist when it answers by itself or from a press; one
   that would prompt (Firefox) is not prompted unasked. One device's copy is one copy: the screen says "Only 1 copy".
   The stores are filled first, so a device's copy never means one fewer in them.
4. **The sealed list records it like any store** (ADR-0419 decision 2): kind 3 is a durable device, kind 5 one that may be
   cleared. The location is a random value, not a DeviceID; the label is the platform name ("Android", "Mac"). Only the
   device itself says what it holds: a reader takes a device's pieces from that device's own list, so a copy another list
   carried over never outlives the device dropping it.
5. **Bytes are the same sealed bytes** as in every store, held in the identity's sealed storage on the device. A device
   copies them from a store it can reach, or seals them again from its own copy of the message.
6. **A file can be saved from the pool** on a press, from this device's copy or a reachable store. A file only on a
   device that is not here is shown as that.

## Not built

Moving pieces straight between two of the person's devices. The same-Wi-Fi channel (ADR-0158) is opened for a contact;
there is none between a person's own devices, and making one needs its own decision.

## Limits

- "Costs nothing" is the platform's own hint; a metered Wi-Fi it does not report is used.
- A lost or wiped device is counted until the person removes it from the places.
- A browser can still lose a granted store if the person clears site data; the device says so at its next pass.
- The list travels through the stores, so a second device needs at least one store to join from.

## Where did authority go?

Nowhere. A device keeps sealed bytes for files its person already holds the keys to. Stores learn nothing new: the
device entry is inside the sealed, padded list.
