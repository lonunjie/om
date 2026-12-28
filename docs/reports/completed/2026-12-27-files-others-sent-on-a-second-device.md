# Getting a file someone else sent onto your second device (design note)

**Built as option 1 on 2026-12-28** ([ADR-0416](../../../decisions/ADR-0416-a-received-file-asked-for-from-your-own-device.md)).

**Design sources read:** ADR-0407 in full; the storage lines of [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../../architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md) on location records,
direct transfer and putting the same ciphertext back, and the `BlobLocationRecord` schema. The rest of the storage
documents were not read for this note.

## The case

Your phone opened a photo from a friend. A week later your new laptop opens the same chat, and their Beacon no longer
holds the photo. The laptop has the message and its key, but nowhere to fetch the bytes from. ADR-0407 covers only files
you sent yourself.

## Options

1. **Your other device supplies it, through your own Beacon (the one I would take).** The laptop asks your devices, as in
   ADR-0407. The phone puts the same sealed bytes on **your** Beacon and tells only your devices where they are. The
   bytes and their digest do not change, so the laptop can check them against the message. Your friend sees nothing.
   - Needs: your devices keeping the sealed bytes of files they received (today only sent files are kept, 64 files and
     64 MiB), and a way to tell your own devices the new place. That is either a `BlobLocationRecord` or a new record
     between your own devices. Which one the design allows for a file someone else uploaded is not yet checked.
2. **Straight from device to device on the same network.** Nothing is uploaded, but no local route between your own
   devices is designed (ADR-0158 chooses the route per contact).
3. **Ask the friend to send it again.** Works today.

If none of your devices kept the file, only the friend can send it again.

## Before building

The operator says yes to option 1, then the storage, identity and privacy documents are read in full, including how much
space a phone may give to kept files.
