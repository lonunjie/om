// SPDX-License-Identifier: MPL-2.0

import type { PortabilityCopy } from "../copy";

export const testCopy: PortabilityCopy = {
  title: "Import and export",
  loading: "Checking which import and export options are available…",
  loadFailed: "Couldn’t load the import and export options.",
  retry: "Try again",
  back: "Back",
  reasons: {
    device_unavailable: "This device can’t do this.",
    unsupported: "This version of OM doesn’t support this.",
    policy_denied: "Your current settings don’t allow this.",
    unauthorized_device: "Use a device that’s already linked to this account.",
    wrong_account: "This archive belongs to a different account.",
    invalid_scope: "Check the chats and dates you chose, then try again.",
    not_an_archive: "Choose an OM Portable Archive file.",
    key_required:
      "This archive is protected in a way this version of OM can’t open.",
    wrong_passphrase:
      "That passphrase doesn’t open this archive. Check it and try again.",
    wrong_recovery_key:
      "That recovery key doesn’t open this archive. Check it and try again.",
    recovery_key_format:
      "That isn’t a whole recovery key. Check for missing or extra letters and try again.",
    invalid_archive: "OM couldn’t read this archive. Try another file.",
    integrity_failure: "The archive didn’t pass its checks. Try another copy.",
    too_large: "This file is too large for this device to handle.",
    read_failed:
      "OM couldn’t open the file. Choose it again or try another file.",
    write_failed: "OM couldn’t save the export. Try again.",
  },
  format: {
    archive: "OM Portable Archive",
    readable: "Readable copy",
  },
  mode: {
    read_only: "Read-only history",
    same_account: "Restore history to this account",
  },
  export: {
    title: "Export history",
    scope: "Choose what to export",
    format: "File format",
    formatHint: {
      archive: "A file that apps supporting the OM archive format can import.",
      readable: "Text files you can open and read.",
    },
    history: "History",
    historyKind: {
      chat: "Chats",
      space: "Spaces",
      publication: "Publications",
    },
    allHistory: "All available history",
    chooseHistory: "Choose individual chats, spaces or publications",
    noHistory: "There’s no history available to export in this format.",
    dates: "Date range",
    dateHint: "Leave a date blank for no limit on that end.",
    from: "From",
    to: "To",
    contents: "Include in the export",
    content: {
      media: "Attachments and media",
      contacts: "Contacts",
      aliases: "Aliases and profiles",
      provenance: "Information about where messages came from",
      local_preferences: "Bookmarks, pins and preferences",
    },
    noFormats: "No export formats are available.",
    chooseFormat: "Choose an available file format to continue.",
    chooseScope: "Choose the history or other items you want to export.",
    review: "Review export",
    plaintext:
      "The export is unencrypted. Anyone who gets a copy can read its contents.",
    archiveRetention:
      "This archive leaves out disappearing and view-once messages.",
    readableRetention: "A readable copy always leaves out view-once messages.",
    includeDisappearing: "Include disappearing messages in this copy",
    disappearingWarning:
      "Disappearing messages you include will stay in the exported files after their timers end.",
    protect: "Protect with a passphrase",
    protectHint:
      "Recommended. Only someone who knows the passphrase can open the archive.",
    passphrase: "Passphrase",
    confirmPassphrase: "Type the passphrase again",
    passphraseGuidance: (min) =>
      `Use at least ${String(min)} characters. A few unrelated words are easy to remember and hard to guess. If you lose the passphrase, nobody can open this archive, not even OM.`,
    passphraseTooShort: (min) => `Use at least ${String(min)} characters.`,
    passphraseTooLong: (max) => `Use no more than ${String(max)} characters.`,
    passphraseMismatch: "The two passphrases don’t match.",
    protectedNotice:
      "The archive will be encrypted with your passphrase before it’s saved.",
    saveProtected: "Save protected archive",
    protectedSaved:
      "Keep your passphrase somewhere safe. You’ll need it to open this archive.",
    recoveryKeyOption: "Also make a recovery key",
    recoveryKeyOptionHint:
      "A second way to open the archive if you forget the passphrase. You’ll see the key once, right after saving.",
    recoveryKeyTitle: "Your recovery key",
    recoveryKeyKeep:
      "Write it down, print it or keep it in your password manager. It opens this archive without the passphrase, so keep it as safe as the archive. OM can’t show it to you again.",
    recoveryKeyCopy: "Copy recovery key",
    recoveryKeyCopied:
      "Copied. Paste it into your password manager now.",
    recoveryKeyCopiedOpen:
      "Copied. Other apps on this device may be able to read what you copy, so paste the key into your password manager now, then clear your clipboard.",
    recoveryKeyCopyFailed:
      "Couldn’t copy the key. Select it and copy it yourself, or write it down.",
    save: "Save unencrypted export",
    saving: "Saving your export…",
    cancelled: "Export cancelled.",
    failed: "Couldn’t start the export. Try again.",
    saved: "Export saved",
    again: "Export again",
  },
  import: {
    title: "Import history",
    chooseFile: "Choose archive file",
    changeFile: "Choose another archive",
    choosing: "Opening the archive…",
    chooseFirst: "Choose an archive file to continue.",
    locked: "This archive is protected. Enter its passphrase to open it.",
    passphrase: "Archive passphrase",
    unlock: "Open archive",
    unlocking: "Checking the passphrase…",
    unlockFailed: "Couldn’t check the passphrase. Try again.",
    lockedRecoveryKey:
      "This archive is protected. Enter its recovery key to open it.",
    recoveryKey: "Recovery key",
    recoveryKeyHint: (count) =>
      `${String(count)} letters and numbers. Spaces and capitals don’t matter.`,
    useRecoveryKey: "Use the recovery key instead",
    usePassphrase: "Use the passphrase instead",
    mode: "Import as",
    modeHint: {
      read_only:
        "You can read the imported history on this device. It gives you no access to send in those chats.",
      same_account:
        "Restore history on a device already linked to this account. The archive can’t change who has access.",
    },
    start: "Import history",
    importing: "Importing history…",
    fileCancelled: "File selection cancelled.",
    cancelled: "Import cancelled.",
    chooseFailed: "Couldn’t open the file chooser. Try again.",
    failed: "Couldn’t start the import. Try again.",
    imported: {
      read_only: "Imported as read-only history",
      same_account: "History restored to this account",
    },
  },
  repack: {
    title: "Update this archive",
    hint:
      "Save a new copy in the newest format, so newer versions of OM keep opening it. Your original file isn’t changed or deleted.",
    protectedHint:
      "Choose a passphrase for the new copy. It can be the same one as before.",
    plainHint:
      "Add a passphrase if you want the new copy protected. Leave it empty to keep it unprotected.",
    passphrase: "Passphrase for the new copy",
    confirmPassphrase: "Type it again",
    recoveryKeyOption: "Also make a recovery key for the new copy",
    start: "Save updated copy",
    working: "Updating the archive…",
    cancelled: "The updated copy wasn’t saved.",
    failed: "Couldn’t update the archive. Your original file is unchanged.",
    saved: "Saved an updated copy. Your original file is unchanged.",
  },
  report: {
    title: "What carried over",
    source: "Source",
    destination: "Destination",
    from: {
      local_history: "History on this device",
      archive: "OM Portable Archive",
    },
    section: {
      preserved: "Kept",
      lossy: "Changed or left out",
      unverifiableAuthorship: "Who wrote it",
      missingMedia: "Missing attachments",
      timestampLimitations: "Dates and times",
      unsupportedFeatures: "Features that couldn’t carry over",
    },
    detail: {
      history: "History records kept",
      media: "Attachments kept",
      contacts: "Contacts kept",
      aliases: "Aliases and profiles kept",
      provenance: "Source information kept",
      local_preferences: "Bookmarks, pins and preferences kept",
      canonical_evidence: "Original message evidence kept",
      canonical_evidence_absent:
        "This export contains no original message evidence.",
      retention_unclassified:
        "Messages omitted because their keep or delete settings are unknown",
      outside_scope: "Items outside your selection",
      private_material: "Private account material left out",
      view_once: "View-once items left out",
      disappearing: "Disappearing items left out",
      expired: "Expired items left out",
      stale_control: "Older account or chat settings left inactive",
      control_needs_live_validation:
        "Archived access settings that need a current check",
      unverified_objects: "Items OM couldn’t verify",
      unverified_authorship: "Messages whose sender OM couldn’t verify",
      quarantined_records: "History records left out after checks",
      missing_media: "Attachments missing from the archive",
      unverified_timestamps: "Dates and times OM couldn’t verify",
      reactions_flattened: "Reactions were simplified",
      edits_unavailable: "Message edits couldn’t carry over",
      topics_unavailable: "Chat topics couldn’t carry over",
      deletion_history_unknown: "Past deletions couldn’t be checked",
    },
    count: (label, count) => `${label} (${count.toLocaleString("en")})`,
    empty: "No details were reported.",
  },
};
