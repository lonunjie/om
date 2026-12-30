import type { PhotoPickerCopy } from "../profile/PhotoPicker";
import type { CloudflareSignInCopy } from "./CloudflareSignIn";
import type { HomeCopy } from "../home/copy";
import type { LostDevicesCopy } from "../recovery/lostCopy";
import type { JoinCopy } from "../devices/copy";
import type {
  ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason,
} from "@om/platform-api";

export type InviteParseErrorCode = "empty" | "too_long" | "malformed";
/** Machine codes for controls that are hidden because a slot or capability is missing. */
export type InviteUnavailableCode = "qr_renderer_missing" | "scan_slot_missing" | "camera_unavailable";

/** All user-visible strings for first run. Components contain no copy; callers supply (localized) text. */
export interface OnboardingCopy {
  /** Page chrome shared by every step. */
  readonly frame: { readonly brand: string; readonly beta: string; readonly step: (n: number, total: number) => string };
  readonly welcome: { readonly heading: string; readonly body: string; readonly start: string };
  /**
   * "I already use OM" (deviation D24). Present only on a host that can link a device; without it first run is unchanged.
   * The two choices are equal. The join path protects this device first (no name: the account already has one), then asks for the link.
   */
  readonly join?: {
    readonly choiceHeading: string;
    readonly startNew: string;
    readonly startNewHint: string;
    readonly useExisting: string;
    readonly useExistingHint: string;
    readonly protectHeading: string;
    readonly protectBody: string;
    readonly protectAction: string;
    readonly back: string;
    readonly link: JoinCopy;
    /** "I lost my devices": a quiet choice below the two equal ones, so a person who lost everything is not pushed into the wrong path. */
    readonly recover?: {
      readonly choice: string;
      readonly hint: string;
      readonly protectHeading: string;
      readonly protectBody: string;
      readonly protectAction: string;
      readonly lost: LostDevicesCopy;
    };
  };
  readonly protect: {
    readonly heading: string;
    /** Optional: the first page asks one question and says nothing more. */
    readonly body?: string;
    readonly action: string;
    /** Under the button: what happens next, so the device's own prompt is no surprise. */
    readonly actionHint?: string;
    readonly working: string;
    readonly passkeyUser: { readonly name: string; readonly displayName: string };
    readonly defaultProfileLabel: string;
    /**
     * Asks for the name the other person sees (an invitation carries it). Without this slot nothing is asked and the profile
     * gets `defaultProfileLabel`, so every chat partner would read the same word.
     */
    readonly name?: { readonly label: string; readonly missing: string; readonly tooLong: (max: number) => string };
    /** The optional photo circle beside the name (ADR-0357). Absent: no circle. */
    readonly photo?: PhotoPickerCopy;
    readonly resultHeading: string;
    /** Summary label for the collapsed explanation of how chats are protected. */
    readonly moreOptions: string;
    readonly method: Readonly<Record<WrappingMethod, string>>;
    readonly reason: Readonly<Record<WrappingReason, string>>;
    /** ADR-0129: a synced passkey's PRF wraps the vault. */
    readonly reducedAtRest: string;
    /** A copy of this browser profile can open local data without any passkey prompt. */
    readonly deviceKeyLimit: string;
    readonly nativeRecommended: string;
    readonly limitsHeading: string;
    readonly limits: Readonly<Record<LimitCode, string>>;
    readonly needsGesture: Readonly<Record<VaultStage, string>>;
    readonly continueCeremony: string;
    /** Shown while the device's own lock prompt is open: say what is happening before it feels stuck. */
    readonly waiting: { readonly body: string; readonly slow: string; readonly skip: string };
    readonly errors: Readonly<Record<VaultErrorReason, string>>;
    readonly retry: string;
    readonly existing: Readonly<Record<"already_exists" | "corrupt", string>>;
    readonly openRecovery: string;
    readonly profileFailed: string;
    readonly retryProfile: string;
    /** Optional passphrase layer (Argon2id). Off by default; a forgotten passphrase cannot be recovered. */
    readonly passphrase: {
      readonly toggle: string;
      readonly hint: string;
      readonly warning: string;
      readonly label: string;
      readonly confirmLabel: string;
      readonly tooShort: (min: number) => string;
      readonly mismatch: string;
      readonly slowNote: string;
    };
  };
  readonly recovery: {
    readonly heading: string;
    readonly body: string;
    readonly shownAnnouncement: string;
    readonly keyLabel: string;
    readonly group: (n: number, total: number) => string;
    readonly loading: string;
    readonly unavailable: string;
    readonly copy: string;
    readonly copied: string;
    readonly copyUnavailable: string;
    /** Shown after a copy that could not be marked sensitive: other apps may be able to read the clipboard. */
    readonly copiedOpen: string;
    readonly copyFailed: string;
    readonly toVerify: string;
    readonly verifyHeading: string;
    /** The second written code (ADR-0443), made under Maximum Privacy. */
    readonly second: {
      readonly step: (n: number) => string;
      readonly heading: string;
      readonly body: string;
      readonly shownAnnouncement: string;
      readonly keyLabel: string;
    };
    readonly verifyBody: string;
    readonly verifyField: (n: number) => string;
    readonly showAgain: string;
    readonly saved: string;
    readonly confirming: string;
    readonly confirmFailed: string;
  };
  readonly invite: {
    readonly heading: string;
    readonly body?: string;
    readonly share: string;
    readonly shareTitle: string;
    readonly shareText: string;
    readonly shareFailed: string;
    /** What to do with the link once it is on screen, in one plain sentence. */
    readonly copyLink: string;
    readonly copied: string;
    readonly copyFailed: string;
    /** Sharing is not available here, so the link was copied instead. */
    readonly sharedByCopy: string;
    readonly linkLabel: string;
    /** The switch on an invite (ADR-0361). */
    readonly autoAdd: string;
    readonly autoAddHint: string;
    readonly expires: (epochMs: number) => string;
    readonly showQr: string;
    readonly qrLabel: string;
    /** "My QR code" as its own screen: the picture, and ways to hand it on. */
    readonly qrScreen: {
      readonly title: string; readonly making: string; readonly share: string; readonly save: string;
      /** Said when a picture leaves and the first scan will now wait for a yes. */
      readonly askFirst: string; readonly imageFailed: string; readonly retry: string;
    };
    readonly scan: string;
    readonly scanDenied: string;
    readonly scanNothing: string;
    readonly acceptHeading: string;
    readonly acceptLabel: string;
    readonly haveInvite: string;
    readonly accept: string;
    readonly parseError: Readonly<Record<InviteParseErrorCode, string>>;
    readonly rejected: Readonly<Record<RejectReason, string>>;
    readonly failed: string;
    /** The request is saved on this device and goes out once a provider is connected (nothing was sent yet). */
    readonly queued: string;
    readonly skip: string;
  };
  /** An invitation that arrived as a link (a camera scan or a chat app opened it): confirm, then say what happens next. */
  readonly incoming: {
    readonly heading: string;
    readonly body: string;
    readonly accept: string;
    readonly decline: string;
    readonly accepting: string;
    readonly parseError: string;
    readonly rejected: Readonly<Record<RejectReason, string>>;
    readonly failed: string;
    readonly queued: string;
  };
  readonly home: {
    readonly toggle: string;
    readonly heading: string;
    readonly loading: string;
    readonly loadFailed: string;
    readonly tier: (tier: string) => string;
    /** One plain sentence on what a Home is, shown first. */
    readonly intro: string;
    readonly observers: Readonly<Record<HomeObserverCode, string>>;
    readonly migrationAvailable: string;
    readonly migrationUnavailable: string;
    readonly origin: Readonly<Record<ClientOriginChoiceCode, string>>;
  };
  /** The first-run page where a person sets up their own delivery service (ADR-0186). */
  readonly relay: RelaySetupCopy;
}

/**
 * Wording for `RelaySetup`. The person-facing word is "delivery service". The vendor is named only in `cloudflare` (ADR-0186
 * decision 2: "they better know it's Cloudflare"); the copy test allows provider names in that group and nowhere else.
 */
export interface RelayAccountsCopy {
  readonly heading: string;
  readonly intro: string;
  /** Each account is one short step with its own confirmation button. */
  readonly cloudflare: RelayAccountStepCopy;
  readonly git: RelayAccountStepCopy & { /** Advice for a person who does not want to share all their repositories with Cloudflare. */ readonly shareAdvice: string };
  /** Said once, honestly: these sign-up screens belong to other companies and have been tried only partly. */
  readonly unverified: string;
  readonly confirm: string;
  /** Visible and spoken state of a confirmed step (state is never colour alone). */
  readonly confirmed: string;
  readonly next: string;
  readonly nextWaiting: string;
  readonly back: string;
}

export interface RelayAccountStepCopy {
  readonly heading: string;
  readonly body: string;
}

export interface RelaySetupCopy {
  readonly heading: string;
  /** The small link under the one big card that opens the other ways. */
  readonly otherWays: string;
  /** "I already use OM": this device joins the Beacon of the person's other device, with no sign-in (ADR-0377). */
  readonly useExisting: {
    readonly choice: string;
    readonly line: string;
    readonly checking: string;
    readonly failed: Readonly<Record<"not_a_link" | "unreachable" | "too_old" | "failed", string>>;
  };
  /** The small disclosure that holds details a person does not need to go on. */
  readonly learnMore: string;
  /** The line under each not-built way: it is coming later. */
  readonly advancedIntro: string;
  /** Ways that are listed and not built yet: shown as choices that cannot be pressed. */
  readonly later: { readonly items: readonly string[] };
  /** The only strings that may name a vendor. */
  readonly cloudflare: {
    readonly steps: readonly string[];
    readonly addressExample: string;
    /** R-164 (HOME_ONBOARDING 5): steer to a passkey or security key and give the reason. */
    readonly protect: string;
    readonly open: string;
    readonly opensNewTab: string;
    readonly openAgain: string;
    /** Guidance for outcomes seen in the other tab. OM cannot observe those outcomes. */
    readonly help: {
      readonly heading: string;
      readonly repositoryAccess: string;
      readonly gitLabUnavailable: string;
      readonly quota: string;
      readonly failed: string;
      readonly wrongValue: string;
    };
    readonly notReady: string;
    /** After `setup.notLocked`: where in the vendor's account the person sets the setup value, so the refusal has a way forward. */
    readonly fixValue: string;
    readonly accounts: RelayAccountsCopy;
    /** Setup with a vendor sign-in and no code-host account (ADR-0349); shown only when the host offers it. */
    readonly signIn: CloudflareSignInCopy;
    /** The deploy-button choice: its label, its one line, the details behind its info button and that button's name. */
    readonly otherWay: string;
    readonly otherWayLine: string;
    readonly otherWayInfo: readonly string[];
    readonly otherWayMore: string;
  };
  readonly setup: {
    readonly heading: string;
    readonly valueLabel: string;
    readonly valueNote: string;
    readonly preparing: string;
    readonly prepareFailed: string;
    readonly copy: string;
    readonly copied: string;
    readonly copyFailed: string;
    readonly addressLabel: string;
    readonly addressHint: string;
    readonly setupValueInAddress: string;
    readonly check: string;
    readonly checking: string;
    readonly saveFailed: string;
    /** The address answered as a delivery service that does not ask for the setup value, so anyone could use it: refused (ADR-0186, owner admission). */
    readonly notLocked: string;
    /** After an address that did not answer yet: a new deployment can take a few minutes to start answering. */
    readonly justDeployed: string;
    /** The person pasted the address of a sign-in or setup page (the vendor's dashboard, a code host) instead of their delivery service's. */
    readonly wrongPageInAddress: string;
    /** Shown when the page reopens on the setup step because a setup value was already made on this device (a phone reloaded the tab). */
    readonly welcomeBack: string;
    readonly back: string;
  };
  /** What a probe can say about the typed address (the same lines as Settings > Message delivery). */
  readonly invalid: HomeCopy["invalid"];
  readonly result: HomeCopy["result"];
}

/** Strings for unlocking an existing vault. Separate from first-run copy: it is used on every later start. */
export interface UnlockCopy {
  readonly heading: string;
  /** What to do when the device itself asks (passkey, fingerprint, face). */
  readonly body: string;
  /** What to do when a password of the person's own is set: the field is already in front of them. */
  readonly bodyPassphrase: string;
  readonly passphraseLabel: string;
  readonly unlock: string;
  readonly working: string;
  readonly workingSlow: string;
  readonly continueCeremony: string;
  readonly needsGesture: Readonly<Record<VaultStage, string>>;
  readonly errors: Readonly<Record<VaultErrorReason, string>>;
  readonly openRecovery: string;
}
