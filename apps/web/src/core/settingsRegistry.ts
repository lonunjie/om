// Every setting and every Settings action, registered once (ADR-UIUX-0019). Settings has one progressive-disclosure
// design: a profile card, seven main-list pages, Advanced, and a tier for each setting. Feature work never adds a
// main-list row; it registers its setting here, on an existing page, at a tier (new settings start one tier deeper than
// their author thinks). `settingsRegistry.test.ts` fails when a setting is rendered without being registered here, or is
// registered without a valid page, section or tier.
//
// Rendered settings carry a `data-setting` attribute with their key; each section of a page carries `data-settings-section`.
// Search words live in the copy (`appStrings.settingsWords`), keyed by the same key, and keep the old names.
import type { SettingsPage, SettingsSection } from "../route/place";

/** 1 page top (most people change it), 2 the page's "More" fold, 3 Advanced, 4 only in "Edit all settings". Tier 0 is "no setting". */
export type SettingsTier = 1 | 2 | 3 | 4;
export type SettingsPageId = Exclude<SettingsPage, "menu">;

/** The seven main-list pages, in their order. Profile is the card above them; Advanced is the small row below. */
export const MAIN_LIST: readonly SettingsPageId[] = ["notifications", "privacy", "storage", "devices", "appearance", "beacon", "help"];
export const ALL_PAGES: readonly SettingsPageId[] = ["profile", ...MAIN_LIST, "advanced"];

/** Which page each section belongs to, in the order the page shows them. */
export const SECTION_PAGE: Readonly<Record<SettingsSection, SettingsPageId>> = {
  photo: "profile",
  addProfile: "profile",
  delete: "profile",
  alerts: "notifications",
  lock: "privacy",
  protection: "privacy",
  recovery: "privacy",
  backup: "storage",
  history: "storage",
  storageUsed: "storage",
  pool: "storage",
  devices: "devices",
  agent: "devices",
  bots: "devices",
  display: "appearance",
  delivery: "beacon",
  beaconSees: "beacon",
  help: "help",
  madeOf: "help",
  support: "help",
  about: "help",
  plugins: "advanced",
  diagnostics: "advanced",
  rawEditor: "advanced",
};
export const SECTION_ORDER: readonly SettingsSection[] = Object.keys(SECTION_PAGE) as SettingsSection[];
export const sectionsOf = (page: SettingsPageId): readonly SettingsSection[] => SECTION_ORDER.filter((s) => SECTION_PAGE[s] === page);

interface Entry {
  /** Stable, dotted, page first. Also the `data-setting` value and the raw editor's key. */
  readonly key: string;
  /** A value a person chooses, or an action they take (a ceremony, a file, a list to manage). */
  readonly kind: "setting" | "action";
  /** The default for a setting; null where setup chooses it or "off" has no value. Actions have none. */
  readonly default?: string | number | boolean | null;
  readonly page: SettingsPageId;
  readonly section: SettingsSection;
  readonly tier: SettingsTier;
  /** The decision that owns it. */
  readonly adr: string;
}

export const SETTINGS_REGISTRY = [
  // Optional, never required (ADR-0357): the tappable circle on the profile card; sent only to contacts, end-to-end encrypted.
  { key: "profile.photo", kind: "action", page: "profile", section: "photo", tier: 1, adr: "ADR-0357" },
  { key: "profile.addProfile", kind: "action", page: "profile", section: "addProfile", tier: 1, adr: "ADR-UIUX-0019" },
  { key: "profile.delete", kind: "action", page: "profile", section: "delete", tier: 2, adr: "ADR-0294" },

  // Off until the person turns it on: the browser needs their tap, and the push service learns when this device is woken (ADR-0210).
  { key: "notifications.closedAppAlerts", kind: "setting", default: false, page: "notifications", section: "alerts", tier: 1, adr: "ADR-0210" },
  // A short chime for a new message (ADR-0398): follows the notifications switch until the person chooses.
  { key: "notifications.sound", kind: "setting", default: null, page: "notifications", section: "alerts", tier: 1, adr: "ADR-0398" },
  // A voice call starts at the ear unless this is on; only the Android app can choose (ADR-0472).
  { key: "notifications.callSpeaker", kind: "setting", default: false, page: "notifications", section: "alerts", tier: 2, adr: "ADR-0472" },
  // Which chats may wake this device (ADR-UIUX-0019 amendment): applied by quieting their mailboxes at the Beacon, as a mute does (ADR-0311).
  { key: "notifications.chats", kind: "setting", default: true, page: "notifications", section: "alerts", tier: 2, adr: "ADR-UIUX-0019" },
  // Channels while OM is closed (ADR-0365 amendment): off for followed channels, on for posters' posts in one's own. Each channel can differ.
  { key: "notifications.followedChannels", kind: "setting", default: false, page: "notifications", section: "alerts", tier: 2, adr: "ADR-0365" },
  { key: "notifications.ownChannels", kind: "setting", default: true, page: "notifications", section: "alerts", tier: 2, adr: "ADR-0365" },
  { key: "notifications.rooms", kind: "setting", default: true, page: "notifications", section: "alerts", tier: 2, adr: "ADR-UIUX-0019" },

  { key: "privacy.lockMethod", kind: "setting", default: null, page: "privacy", section: "lock", tier: 1, adr: "ADR-0180" },
  { key: "privacy.idleLock", kind: "setting", default: null, page: "privacy", section: "lock", tier: 2, adr: "ADR-UIUX-0019" },
  { key: "privacy.protectionLevel", kind: "setting", default: "recommended", page: "privacy", section: "protection", tier: 1, adr: "ADR-0138" },
  // One switch for both directions, off until the person turns it on (ADR-0388).
  { key: "privacy.readReceipts", kind: "setting", default: false, page: "privacy", section: "protection", tier: 2, adr: "ADR-0388" },
  { key: "privacy.presence", kind: "setting", default: false, page: "privacy", section: "protection", tier: 2, adr: "ADR-0403" },
  { key: "privacy.linkPreviews", kind: "setting", default: false, page: "privacy", section: "protection", tier: 2, adr: "ADR-0327" },
  { key: "privacy.contactSharing", kind: "setting", default: false, page: "privacy", section: "protection", tier: 2, adr: "ADR-0401" },
  // Both on until turned off, and carried to the account's other devices (ADR-0442, the operator's call).
  { key: "privacy.forwardSender", kind: "setting", default: true, page: "privacy", section: "protection", tier: 2, adr: "ADR-0442" },
  { key: "privacy.forwardMyName", kind: "setting", default: true, page: "privacy", section: "protection", tier: 2, adr: "ADR-0442" },
  // Off: a channel's owner only counts this person among followers. Each channel can differ (ADR-0365 amendment).
  { key: "privacy.channelName", kind: "setting", default: false, page: "privacy", section: "protection", tier: 2, adr: "ADR-0365" },
  { key: "privacy.recoveryKey", kind: "action", page: "privacy", section: "recovery", tier: 1, adr: "ADR-0111" },
  { key: "privacy.safetyCode", kind: "action", page: "privacy", section: "recovery", tier: 1, adr: "ADR-0205" },

  { key: "storage.backupFile", kind: "action", page: "storage", section: "backup", tier: 1, adr: "ADR-0184" },
  { key: "storage.importExport", kind: "action", page: "storage", section: "history", tier: 2, adr: "ADR-0342" },
  { key: "storage.used", kind: "action", page: "storage", section: "storageUsed", tier: 2, adr: "ADR-UIUX-0019" },
  // Off until the person turns it on and adds a place of their own (ADR-0419).
  { key: "storage.pool", kind: "action", page: "storage", section: "pool", tier: 2, adr: "ADR-0419" },

  { key: "devices.linked", kind: "action", page: "devices", section: "devices", tier: 1, adr: "ADR-0192" },
  // Tier 1: shown only to an invited person still on a friend's Beacon, who may have made a second OM without meaning to.
  { key: "devices.agent", kind: "action", page: "devices", section: "agent", tier: 2, adr: "ADR-0421" },
  // Connected services: every bot in the person's groups (ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE section 2 rule 7).
  { key: "devices.bots", kind: "action", page: "devices", section: "bots", tier: 2, adr: "ADR-0448" },
  { key: "devices.useExisting", kind: "action", page: "devices", section: "devices", tier: 1, adr: "ADR-0377" },

  // Follows the device unless chosen; kept in this browser, read before the words are built (ADR-0462).
  { key: "appearance.language", kind: "setting", default: "auto", page: "appearance", section: "display", tier: 2, adr: "ADR-0462" },
  { key: "appearance.theme", kind: "setting", default: "auto", page: "appearance", section: "display", tier: 1, adr: "ADR-0068" },
  { key: "appearance.textSize", kind: "setting", default: "default", page: "appearance", section: "display", tier: 1, adr: "ADR-0068" },
  { key: "appearance.density", kind: "setting", default: "comfortable", page: "appearance", section: "display", tier: 2, adr: "ADR-0068" },
  { key: "appearance.motion", kind: "setting", default: "system", page: "appearance", section: "display", tier: 2, adr: "ADR-0068" },
  // How lively OM is; never Protection, and the motion setting wins over it (ADR-0159).
  { key: "appearance.feel", kind: "setting", default: "balanced", page: "appearance", section: "display", tier: 2, adr: "ADR-0159" },
  { key: "appearance.wallpaper", kind: "setting", default: "none", page: "appearance", section: "display", tier: 2, adr: "ADR-0394" },
  // Chats only until the person adds more; hiding a tab never hides what it opens (ADR-0159).
  { key: "appearance.tabs", kind: "setting", default: "calls, people, files", page: "appearance", section: "display", tier: 2, adr: "ADR-0159" },

  { key: "beacon.service", kind: "setting", default: null, page: "beacon", section: "delivery", tier: 1, adr: "ADR-0186" },
  // Tier 2, not 3: Advanced holds only plugins' own settings, diagnostics and the raw editor (ADR-UIUX-0019 decision 1, job 2).
  { key: "beacon.moreServices", kind: "setting", default: null, page: "beacon", section: "delivery", tier: 2, adr: "ADR-0022" },
  { key: "beacon.guests", kind: "action", page: "beacon", section: "delivery", tier: 1, adr: "ADR-0354" },
  // Tier 1: it shows only while the Beacon gives no answer, when nothing else on the page can help.
  { key: "beacon.repair", kind: "action", page: "beacon", section: "delivery", tier: 1, adr: "ADR-0358" },
  // Tier 1: it shows only while a newer signed release exists, and that release may carry a security fix, so it must not hide in a fold.
  { key: "beacon.update", kind: "action", page: "beacon", section: "delivery", tier: 1, adr: "ADR-0358" },
  // It shows only while an up-to-date Beacon has no help for calls. Tier 2: messages work without it, and the page's first five are taken.
  { key: "beacon.calls", kind: "action", page: "beacon", section: "delivery", tier: 2, adr: "ADR-0381" },
  // Tier 1: the ring is how the owner learns the Beacon is near or at its free daily allowance, so its notices must not hide in a fold.
  // A bucket in the person's own Cloudflare account for files they keep (ADR-0425); shown only while the Beacon has none.
  { key: "beacon.files", kind: "action", page: "beacon", section: "delivery", tier: 2, adr: "ADR-0425" },
  // The Beacons in the person's Cloudflare account (ADR-0470). Tier 2: a thing done rarely, and nothing on the page waits for it.
  { key: "beacon.extras", kind: "action", page: "beacon", section: "delivery", tier: 2, adr: "ADR-0470" },
  { key: "beacon.freeUse", kind: "action", page: "beacon", section: "delivery", tier: 1, adr: "ADR-0356" },
  { key: "beacon.whatItSees", kind: "action", page: "beacon", section: "beaconSees", tier: 2, adr: "ADR-UIUX-0019" },

  { key: "help.report", kind: "action", page: "help", section: "help", tier: 1, adr: "ADR-0340" },
  // Shown in full first, copied only when the person asks, never sent (CONSTITUTION C-31). Tier 1 by the operator's request (2026-12-21).
  { key: "help.diagnosticLog", kind: "action", page: "help", section: "help", tier: 1, adr: "ADR-UIUX-0019" },
  // A short plain-words page on the pieces (ROADMAP, operator 2026-12-21). Tier 1: it answers "what is this" before anyone asks support.
  { key: "help.madeOf", kind: "action", page: "help", section: "madeOf", tier: 1, adr: "ADR-UIUX-0019" },
  // Support OM (operator, 2026-12-21; 2026-12-27: a row of its own, not under "More"): spreading the word first, money last.
  // It stays closed until pressed and nothing is sent or posted without the person's own press (no growth pressure, AGENT_UX_BRIEF 1).
  { key: "help.support", kind: "action", page: "help", section: "support", tier: 1, adr: "ADR-UIUX-0023" },
  { key: "help.version", kind: "action", page: "help", section: "about", tier: 2, adr: "ADR-UIUX-0023" },
  { key: "help.install", kind: "action", page: "help", section: "about", tier: 1, adr: "ADR-UIUX-0019" },
  { key: "help.whatsNew", kind: "action", page: "help", section: "about", tier: 2, adr: "ADR-UIUX-0019" },
  { key: "help.privacy", kind: "action", page: "help", section: "about", tier: 2, adr: "ADR-UIUX-0019" },
  { key: "help.licenses", kind: "action", page: "help", section: "about", tier: 2, adr: "ADR-UIUX-0019" },

  { key: "advanced.plugins", kind: "setting", default: null, page: "advanced", section: "plugins", tier: 3, adr: "ADR-0298" },
  { key: "advanced.diagnostics", kind: "action", page: "advanced", section: "diagnostics", tier: 3, adr: "ADR-UIUX-0019" },
  { key: "advanced.editAll", kind: "action", page: "advanced", section: "rawEditor", tier: 3, adr: "ADR-UIUX-0019" },
] as const satisfies readonly Entry[];

export type SettingKey = (typeof SETTINGS_REGISTRY)[number]["key"];
export type SettingEntry = Entry & { readonly key: SettingKey };

const BY_KEY: ReadonlyMap<string, SettingEntry> = new Map(SETTINGS_REGISTRY.map((e) => [e.key, e]));
/** Every registered key, in registry order. */
export const SETTING_KEYS: readonly SettingKey[] = SETTINGS_REGISTRY.map((e) => e.key);
export const settingEntry = (key: string): SettingEntry | undefined => BY_KEY.get(key);
export const isRegistered = (key: string): boolean => BY_KEY.has(key);
