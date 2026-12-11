import type { DiscoveryCopy } from "../copy";

const invalid = {
  empty: "invalid:empty", no_domain: "invalid:no_domain", name_too_long: "invalid:name_too_long", name_character: "invalid:name_character",
  name_shape: "invalid:name_shape", mixed_script: "invalid:mixed_script", domain_shape: "invalid:domain_shape", domain_not_ascii: "invalid:domain_not_ascii",
} as const;

export const testCopy: DiscoveryCopy = {
  find: {
    heading: "Find by address", label: "Address", placeholder: "name@example.org", privacy: "privacy-note", search: "Look up", searching: "searching",
    invalid, notFound: "not-found", unreachable: "unreachable", ownAddress: "own-address", failed: "failed", resultLabel: "Found",
    labelNote: "label-note", keyChanged: "key-changed", looksLike: (a) => `looks-like:${a}`, send: "Send request", sent: "sent", queued: "queued",
    rejected: { conflict: "already-asked", expired: "expired" },
  },
  mine: {
    heading: "Your address", body: "mine-body", nameLabel: "Name", publish: "Publish", addressLabel: "Your address", copy: "Copy", copied: "copied",
    copyFailed: "copy-failed", wellKnownHelp: (d) => `well-known:${d}`, unpublish: "Take down", unpublishConfirm: "Confirm take down",
    queued: "mine-queued", failed: "mine-failed", rejected: { conflict: "taken", quota: "quota" }, invalid,
  },
};
