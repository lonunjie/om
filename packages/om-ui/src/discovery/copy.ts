import type { AddressErrorCode, RejectReason } from "@om/platform-api";

/** Every word the address screens show (ADR-0290). The app owns the wording; Core gives only codes. */
export interface DiscoveryCopy {
  readonly find: {
    readonly heading: string;
    readonly label: string;
    readonly placeholder: string;
    /** Shown before the first lookup: who learns what when the person looks an address up (Q-024). */
    readonly privacy: string;
    readonly search: string;
    readonly searching: string;
    readonly invalid: Readonly<Record<AddressErrorCode, string>>;
    readonly notFound: string;
    readonly unreachable: string;
    readonly ownAddress: string;
    readonly failed: string;
    readonly resultLabel: string;
    /** The name was chosen by its owner; nothing checked it. */
    readonly labelNote: string;
    readonly keyChanged: string;
    readonly looksLike: (address: string) => string;
    readonly send: string;
    readonly sent: string;
    readonly queued: string;
    readonly rejected: Partial<Readonly<Record<RejectReason, string>>>;
  };
  readonly mine: {
    readonly heading: string;
    readonly body: string;
    readonly nameLabel: string;
    readonly publish: string;
    readonly addressLabel: string;
    readonly copy: string;
    readonly copied: string;
    readonly copyFailed: string;
    /** For an address at another domain: the document its owner puts at https://<domain>/.well-known/om. */
    readonly wellKnownHelp: (domain: string) => string;
    readonly unpublish: string;
    readonly unpublishConfirm: string;
    readonly queued: string;
    readonly failed: string;
    readonly rejected: Partial<Readonly<Record<RejectReason, string>>>;
    readonly invalid: Readonly<Record<AddressErrorCode, string>>;
  };
}
