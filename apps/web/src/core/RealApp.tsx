// The application composed over the REAL Core (om_wasm.wasm): profile vaults and their encrypted stores, onboarding,
// unlock, the connected shell and an identity switcher. The provider is injected: production passes none and the
// shell says so; the e2e build passes a clearly-named loopback. Nothing here knows what the provider is.
import { commonsGifs } from "./commonsGifs";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { asOperationId, asProfileId, webInviteLink, type ConversationId, type CoreClient, type DeviceVault, type EncryptedKv, type ProfileExecutionContext, type ProfileId, type PlatformAdapter } from "@om/platform-api";
import { browserVaultEnv, createEncryptedKv, createWebDeviceVault, createWebPlatform } from "@om/web-platform";
import {
  DeviceNotices, IosHomeScreen, JoinInvite, Loader, OnboardingFlow, ToastProvider, OnboardingFrame, ProfileProvider, RelaySetup, Text, ThemeProvider, UnlockVault, createActionRegistry, createMemoryKeyValue, createProfileScopedState, createSearchStore,
  useActiveProfile, useCaptureContext, useTheme, type ActionRegistry, type HomeSettingsServices, type OnboardingPlatform, type OnboardingResult, type RelaySetupServices, NOTES_DRAFT_ID, celebrate } from "@om/ui";
import type { AlertsServices, ComposerCapture, DeviceLinkRequest, PluginsService, PortabilityService } from "@om/ui";
import type { NearbyLinkService, NearbyService } from "../../../../packages/om-ui/src/conversations/nearby";
import { PlayOffer } from "../install/PlayOffer";
import { InstallAffordance } from "../install/InstallAffordance";
import { homeScreenFirstSkipped, isAndroidBrowserTab, isIosBrowserTab, isIosHomeScreenApp, isIosInAppBrowser, isIosTooOld, skipHomeScreenFirst } from "../install/useInstall";
import { openedLink } from "../install/openedLink";
import { PasteInvite } from "../install/PasteInvite";
import { AndroidHomeScreenFirst } from "../install/AndroidHomeScreenFirst";
import { getPendingGroupPasses, usePendingGroupLink } from "../invite/pendingGroupLink";
import { getPendingInviteExtras, clearExpectedNewChat, clearPendingInvite, expectNewChat, useExpectedNewChat, usePendingInvite } from "../invite/pendingInvite";
import { Landing } from "../landing/Landing";
import { appStrings as t, iosHomeScreenCopy, joinCopy, joinInviteCopy, joinGroupCopy, loadingLines, mixLines, ownershipLines, deviceScannerCopy, devicesCopy, nearbyScannerCopy, beaconExplainerCopy, onboardingCopy, privateReportForm, recoveryScannerCopy, unlockCopy, useExistingCopy } from "../copy/en";
import { QrCode } from "../qr/QrCode";
import { CHATS, navigate } from "../route/place";
import { useQrScanner } from "../qr/Scanner";
import type { CoreRuntimeOptions, WasmCore } from "@om/core-wasm";
import { prepareGroups, rememberOpenNewGroup, startCore, type WebCoreClient } from "./loadCore";
import { createQueueHost } from "./queueHost";
import type { GroupsSetup } from "./GroupsGate";
import { ROOMS_OFFERED } from "./roomsRelease";
import { relayJustConnected } from "./relaySetup";
import { getJoinHost } from "../join/host";
import { BeaconDown } from "./BeaconDown";
import { makeTesterPair } from "../review/pair";
import { TesterWait } from "../review/screens";
import { readTester, writeTester } from "../review/tester";
import { hostBridge } from "@om/web-platform";
import { choseOwnSetup, clearGuest, clearUseExisting, markUseExisting, wantsExisting, markOwnSetup, forgetJoin, guestStage, readGuest, rememberJoin, takeJoin, writeGuest, passFor } from "../join/guest";
import type { HomeHost } from "./homeSettings";
import type { CallMediaProvider } from "@om/provider-http";
import { presenceHost, pushQuieter, unavailableProvider, type ConfiguredProvider } from "./provider";
import { createPresenceFeed, type PresenceHost } from "./presence";
import { createDraftStore, flushOnLeave, reloadKeepingDrafts, type DraftStore } from "./draftStore";
import { browserPollPace } from "./pollPace";
import { appStopping } from "./appStopped";
import { createProfileRegistry, type ProfileRegistry } from "./registry";
import { clearPendingSafetyCode, readPendingSafetyCode, savePendingSafetyCode } from "./safetyCode";
import { Shell, type DraftSync } from "./Shell";
import { composerCapture } from "./capture";
import { clearNotice, clearNoticesWhenShown, mapsOf } from "./handoff";
import { createAppChannelStore } from "../channels/app";
import type { ChannelStore } from "../channels/types";
import { createAppPoolService } from "../pool/app";
import { createPoolDirect } from "../pool/direct";
import type { PoolService } from "../pool/service";
import { CHANNELS_ON } from "./canary";
import type { ProviderEnv } from "./providerConfig";
import { createBackupServices, type BackupServices } from "./backupServices";
import { createBrowserFileHost, pickAttachment } from "./browserFiles";
import { browserLanEnvironment, createLanPeer, lanChannelCapability, sha256Hex } from "@om/web-platform/lan";
import { createIndexedDbCiphertextCache, createLanDirectTransport, createSameWifiServices, type LanDirectTransport } from "../host/lan";
import { LOCAL_DELIVERY_ON } from "./canary";
import { createCoreHistorySource, createPortabilityService } from "../host/portability/portability";
import { createLockServices, type LockServices } from "./lockServices";
import { readIdleMinutes, writeIdleMinutes, type IdleMinutes } from "./lockPrefs";
import { readDisplay, writeDisplay, type DisplayPrefs } from "./displayPrefs";
import { DisplayContext, useDisplay, type DisplayServices } from "./DisplayScreen";
import { createSyncedPrefs } from "./syncedPrefs";
import type { TypingService } from "../../../../packages/om-ui/src/conversations/typing";
import { useIdleLock } from "./useIdleLock";
import { ClosingProfile } from "./ClosingProfile";
import type { ClosePorts } from "./closeProfile";
import { LeftBehind } from "./LeftBehind";
import { within, type Leaving, type Unfinished } from "./leaving";
import { addBusyProbe } from "../sw/busy";

export interface RealAppProps {
  /** `null`: no provider is configured; the app says so and queues everything locally. */
  readonly provider: ConfiguredProvider;
  /** Always-visible notice above the app (for example the e2e loopback warning). */
  readonly banner?: ReactNode;
  /** Mailbox polling interval; tests and e2e use a short fixed one. Left out, OM slows down while nobody is looking (`pollPace.ts`). */
  readonly pollMs?: number;
  /** Settings > Your Home, when the host can change its Home (the production entry). */
  readonly home?: HomeHost;
  /** Settings > Alerts (ADR-0210): given how many identities this device holds, the services; the production entry. */
  readonly alerts?: (profileCount: () => number) => AlertsServices | undefined;
  /** First-run page where a new install sets up its own delivery service; shown only when `provider` is `null` (ADR-0186). Left out, first run goes straight on. */
  readonly relaySetup?: RelaySetupServices;
  /** Direct file transfer, when the host brings its own transport (the e2e and engineering builds). Left out, a build with same-Wi-Fi delivery
   *  on uses the contact's open same-Wi-Fi channel (ADR-0343). */
  readonly directDriver?: CoreRuntimeOptions["directDriver"];
  /** Called with the running client once Core is up (the e2e build uses it to reach Core the way a second device would). */
  readonly onCore?: (rt: WebCoreClient) => void;
  /** ENGINEERING ENTRY ONLY (ADR-0268, ADR-0299): no release entry passes it. */
  readonly engineering?: EngineeringScope;
  /** How Beacons are reached, for channels (ADR-0365); channels are offered only with it and with `CHANNELS_ON`. */
  readonly providerEnv?: ProviderEnv | undefined;
  /** What a deleted profile leaves on a Beacon, and removing it too (ADR-0377 decision 3); the production entry. */
  readonly leaving?: Leaving;
}

/** Starts Core on the engineering module (verified by the engineering entry) and builds the scoped services for each identity. */
export interface EngineeringScope {
  readonly module: () => Promise<ArrayBuffer>;
  readonly services: (core: Pick<WasmCore, "call">, ctx: ProfileExecutionContext, client: EngineeringClient) => EngineeringServices;
}

/** What the scoped services read of the running client: public queries and their change signal (ADR-0336), and the durable
 * step for engine calls (ADR-0321). */
export type EngineeringClient = Pick<CoreClient, "query" | "subscribe"> & Pick<WebCoreClient, "runEngineStep">;

export interface EngineeringServices {
  readonly plugins?: PluginsService;
  readonly portability?: PortabilityService;
  /** The per-contact same-Wi-Fi choice and "Connect now" (ADR-0323, ADR-0325). The camera for its scan is added here. */
  readonly nearby?: NearbyService;
  /** Typing hints on a contact's open same-Wi-Fi channel (ADR-0288, ADR-0339 amendment): the two switches in the contact sheet and
   *  the line in the open conversation. Off by default in both directions. */
  readonly typing?: TypingService;
}

/** Adds this screen's camera to "Connect now" without copying the service, so `platform` stays live. */
function withNearbyScanner(n: NearbyService | undefined, scanQr: () => Promise<string | null>): NearbyService | undefined {
  const link = n?.link;
  if (n === undefined || link === undefined) return n;
  const scanning: NearbyLinkService = { ...link, scanQr };
  return { get platform() { return n.platform; }, state: (id) => n.state(id), set: (id, on) => n.set(id, on), link: scanning };
}
type ScopeFor = (ctx: ProfileExecutionContext) => EngineeringServices;

/** The local-delivery capability row for the same-Wi-Fi choice; its probe runs only after Core says the choice is available. */
const lanPlatform = createWebPlatform();

/** Release builds (ADR-0343): the same-Wi-Fi choice, "Connect now" and typing hints for each identity, over the release module. */
function sameWifiFor(rt: WebCoreClient, direct: LanDirectTransport | undefined): ScopeFor | undefined {
  const core = rt.sameWifiCore;
  if (core === undefined || direct === undefined) return undefined;
  const lan = browserLanEnvironment();
  return (ctx) => {
    const { nearby, typing } = createSameWifiServices({
      core, ctx, client: rt, direct, platform: lanPlatform, newPeer: () => createLanPeer(lan), sha256: sha256Hex,
      renderQr: (code) => <QrCode payload={code} />,
    });
    return { nearby, typing };
  };
}

/** Pool files straight between the person's own devices (ADR-0466), where the module and this browser can. */
function poolDirectFor(rt: WebCoreClient, ctx: ProfileExecutionContext): ReturnType<typeof createPoolDirect> | undefined {
  const core = rt.sameWifiCore;
  const lan = browserLanEnvironment();
  if (core === undefined || lanChannelCapability(lan) === "unavailable") return undefined;
  return createPoolDirect({
    core, ctx, newPeer: () => createLanPeer(lan), sha256: sha256Hex, renderQr: (code) => <QrCode payload={code} />,
  });
}

interface Ready {
  readonly rt: WebCoreClient;
  readonly vault: DeviceVault;
  readonly registry: ProfileRegistry;
  readonly drafts: DraftStore;
  /** The identity's encrypted store under the search-index subkey (ADR-0208). */
  readonly searchKv: (profileId: ProfileId) => EncryptedKv;
  readonly platform: OnboardingPlatform & Pick<PlatformAdapter, "expressiveMedia" | "files" | "notificationRemoval">;
  readonly capture: ComposerCapture;
  readonly known: readonly ProfileId[];
  readonly scopeFor?: ScopeFor;
}

type Boot = { readonly k: "loading" } | { readonly k: "no_vault" } | { readonly k: "failed" } | ({ readonly k: "ready" } & Ready);

/** What a person sends: a web link on this app's own address (a phone camera or a chat app opens it), never Core's `om:` form. */
const shareLink = (coreLink: string): string => webInviteLink(coreLink, globalThis.location.origin, passFor(coreLink));

const newProfileId = (): ProfileId => asProfileId("p-" + Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""));

/** The last draft writes of the app that was here before: changing the Home restarts RealApp in the same page. */
let draftsLeft: Promise<void> = Promise.resolve();
/** The same for the step its Core was saving: the next Core reads the store only after it, or it would start from half of that step. */
let coreLeft: Promise<void> = Promise.resolve();

export function RealApp({ provider, banner, pollMs, home, alerts, relaySetup, directDriver, onCore, engineering, providerEnv, leaving }: RealAppProps) {
  const beacon = useMemo(() => presenceHost(provider), [provider]);
  // One function for the life of the Beacon: the stores built on it would otherwise be made again at each draw.
  const quietAlerts = useMemo(() => pushQuieter(provider), [provider]);
  const [boot, setBoot] = useState<Boot>({ k: "loading" });
  const [display, setDisplayState] = useState<DisplayPrefs>(readDisplay);
  const [left] = useState(() => leaving?.read());
  const displayServices = useMemo<DisplayServices>(() => ({ value: display, set: (next) => { writeDisplay(next); setDisplayState(next); } }), [display]);
  useEffect(() => {
    const life = { live: true };
    let rt: WebCoreClient | undefined;
    let unbusy: (() => void) | undefined;
    let kept: DraftStore | undefined;
    void (async () => {
      const env = browserVaultEnv("OM");
      if (env === undefined) { if (life.live) setBoot({ k: "no_vault" }); return; } // fail closed: no durable boundary, nothing starts
      try {
        const vault = createWebDeviceVault(env);
        const registry = createProfileRegistry(env.indexedDB);
        const drafts = createDraftStore((id) => createEncryptedKv(vault, { indexedDB: env.indexedDB }, id), draftsLeft);
        kept = drafts;
        unbusy = addBusyProbe(() => drafts.hasPending()); // an update waits while a draft or the scheduled queue is not yet sealed
        const searchKv = (id: ProfileId): EncryptedKv => createEncryptedKv(vault, { indexedDB: env.indexedDB }, id, "search-index");
        let instance: Pick<WasmCore, "call"> | undefined;
        // Same-Wi-Fi delivery in release builds (ADR-0343): files offered straight from a device move over a contact's open same-Wi-Fi
        // channel. One transport for the page; the engineering entry and the e2e build bring their own driver.
        const lanDirect = LOCAL_DELIVERY_ON && engineering === undefined && directDriver === undefined ? createLanDirectTransport() : undefined;
        const driver = directDriver ?? (lanDirect === undefined ? undefined : { transport: lanDirect, cache: createIndexedDbCiphertextCache(env.indexedDB), pickFile: pickAttachment() });
        await coreLeft;
        rt = await startCore({
          vault, indexedDB: env.indexedDB, provider: provider ?? unavailableProvider, pollMs: pollMs ?? browserPollPace(), ...(driver === undefined ? {} : { directDriver: driver }),
          ...(engineering === undefined ? {} : { engineeringModule: engineering.module, onInstance: (core: Pick<WasmCore, "call">) => { instance = core; } }),
          ...(providerEnv === undefined ? {} : { queue: createQueueHost(providerEnv) }),
        });
        const core = instance;
        const runtime = rt;
        const scopeFor: ScopeFor | undefined = engineering !== undefined ? (core === undefined ? undefined : (ctx) => engineering.services(core, ctx, runtime))
          : sameWifiFor(runtime, lanDirect);
        onCore?.(rt);
        const known = await registry.list();
        const platform = createWebPlatform(undefined, { expressiveMedia: rt.expressive.available() });
        if (life.live) setBoot({ k: "ready", rt, vault, registry, drafts, searchKv, platform, capture: composerCapture(platform), known, ...(scopeFor === undefined ? {} : { scopeFor }) });
        else { unbusy(); rt.dispose(); }
      } catch {
        rt?.dispose();
        if (life.live) setBoot({ k: "failed" });
      }
    })();
    return () => { life.live = false; unbusy?.(); if (kept !== undefined) draftsLeft = kept.flush(); rt?.dispose(); if (rt !== undefined) coreLeft = rt.written(); appStopping(Promise.all([draftsLeft, coreLeft])); };
  }, [provider, pollMs, directDriver, onCore, engineering, providerEnv]);

  return (
    <ThemeProvider appearance={display.appearance} textSize={display.textSize} density={display.density} motion={display.motion} wallpaper={display.wallpaper} feel={display.feel}>
      <DisplayContext.Provider value={displayServices}>
      <ToastProvider dismissLabel={t.toastDismiss}>
      <div className="om-app">
      {banner}
      <BeaconDown provider={provider} />
      {left !== undefined && leaving !== undefined ? <LeftBehind leaving={leaving} left={left} onDone={leaving.reconnect} /> : <>
      {boot.k === "loading" ? <Starting /> : null}
      {boot.k === "no_vault" ? <Notice heading={t.vaultUnavailable.heading} body={t.vaultUnavailable.body} /> : null}
      {boot.k === "failed" ? <Notice heading={t.coreFailed.heading} body={t.coreFailed.body} /> : null}
      {boot.k === "ready" ? (
        <Profiles rt={boot.rt} vault={boot.vault} registry={boot.registry} drafts={boot.drafts} searchKv={boot.searchKv} platform={boot.platform} capture={boot.capture} known={boot.known} {...(boot.scopeFor === undefined ? {} : { scopeFor: boot.scopeFor })} callMedia={provider?.mediaCapabilities && provider.issueTurn ? provider as CallMediaProvider : undefined} connected={provider !== null} quietAlerts={quietAlerts} beacon={beacon} {...(home === undefined ? {} : { home })} {...(alerts === undefined ? {} : { alerts })} {...(relaySetup === undefined ? {} : { relaySetup })} providerEnv={providerEnv} {...(leaving === undefined ? {} : { leaving })} />
      ) : null}
      </>}
      </div>
      </ToastProvider>
      </DisplayContext.Provider>
    </ThemeProvider>
  );
}

/** The wait while Core loads: the OM mark breathing, and a slow rotation of playful lines from the theme. */
function Starting() {
  const { theme, feel } = useTheme();
  const playful = loadingLines[theme.loader ?? "calm"];
  const lines = useMemo(() => mixLines(playful, ownershipLines, 3), [playful]); // about one in three says why OM is good
  const [start] = useState(() => Math.floor(Math.random() * lines.length));
  return <Loader label={t.coreLoading} lines={feel === "focus" ? [] : lines} start={start} />;
}

function Notice({ heading, body }: { readonly heading: string; readonly body: string }) {
  return <main className="om-dev-fail"><Text as="h1">{heading}</Text><Text as="p">{body}</Text></main>;
}

interface ProfilesProps { readonly rt: WebCoreClient; readonly vault: DeviceVault; readonly registry: ProfileRegistry; readonly drafts: DraftStore; readonly searchKv: (profileId: ProfileId) => EncryptedKv; readonly platform: OnboardingPlatform & Pick<PlatformAdapter, "expressiveMedia" | "files" | "notificationRemoval">; readonly capture: ComposerCapture; readonly known: readonly ProfileId[]; readonly connected: boolean; readonly callMedia: CallMediaProvider | undefined; readonly quietAlerts: ((mailboxes: ReadonlySet<string>) => void) | undefined; readonly beacon: PresenceHost | undefined; readonly home?: HomeHost; readonly alerts?: (profileCount: () => number) => AlertsServices | undefined; readonly relaySetup?: RelaySetupServices; readonly scopeFor?: ScopeFor; readonly providerEnv: ProviderEnv | undefined; readonly leaving?: Leaving }

/** Which identities exist, which are unlocked, and which one is being created. */
function Profiles({ rt, vault, registry, drafts, searchKv, platform, capture, known: initial, connected, callMedia, quietAlerts, beacon, home, alerts, relaySetup, scopeFor, providerEnv, leaving }: ProfilesProps) {
  const [known, setKnown] = useState<readonly ProfileId[]>(initial);
  // A test account whose two profiles are not made yet (ADR-0461): they are made here, with no setup screen.
  const [pairing, setPairing] = useState(() => { const t = readTester(); return t !== null && !t.paired; });
  const [landOn, setLandOn] = useState<ProfileId | null>(null);
  const [open, setOpen] = useState<ReadonlySet<ProfileId>>(() => new Set());
  const [pending, setPending] = useState<{ readonly id: ProfileId; readonly ctx: ProfileExecutionContext } | null>(null);
  const [error, setError] = useState(false);
  const store = useMemo(() => createProfileScopedState(createMemoryKeyValue()), []); // in memory only: nothing persisted
  const registryRef = useRef(registry);
  const [idle, setIdleState] = useState<IdleMinutes>(readIdleMinutes);
  const openRef = useRef(open);
  openRef.current = open;

  /** Locks every open identity that has something to unlock with (a password or a passkey). A key kept in this browser has nothing to ask for, so locking it would only flicker. */
  const lockOpen = useCallback(async (): Promise<void> => {
    const lockable: ProfileId[] = [];
    for (const id of openRef.current) {
      const w = await vault.wrapping(id);
      if (w.ok && (w.wrapping.passphraseProtected || w.wrapping.method === "webauthn-prf")) lockable.push(id);
    }
    if (lockable.length === 0) return;
    await drafts.flush(); // a locked vault cannot seal, so what was typed is written first and comes back on unlock
    // Words typed during that write need another. Only a few: storage that fails, or someone who keeps typing, must not hold up the lock.
    for (let more = 0; more < 3 && drafts.hasPending(); more++) await drafts.flush();
    for (const id of lockable) { rt.closeProfile(id); vault.lock(id); drafts.forget(id); }
    setOpen((o) => { const n = new Set(o); for (const id of lockable) n.delete(id); return n; });
  }, [rt, vault, drafts]);
  /** Moving away from a delivery service is Core's `retire_home` for every unlocked identity; an identity that is locked right now moves when the person repeats it after unlocking. */
  const retireHome = useCallback(async (relayUri: string): Promise<number> => {
    let stuck = 0;
    for (const id of openRef.current) stuck += await rt.retireHome(rt.contextFor(id), relayUri);
    return stuck;
  }, [rt]);
  const knownCount = useRef(0);
  knownCount.current = known.length + (pending === null ? 0 : 1);
  const boundAlerts = useMemo(() => alerts?.(() => knownCount.current), [alerts]);
  const boundHome = useMemo(() => home?.bindCore?.(retireHome) ?? home, [home, retireHome]);
  const setIdle = useCallback((minutes: IdleMinutes): void => { writeIdleMinutes(minutes); setIdleState(minutes); }, []);

  // Closing or hiding the tab can end the page without a lock: write drafts while the vault is still open.
  useEffect(() => flushOnLeave(drafts), [drafts]);

  // Coming back to the app (or the network) is the moment to ask at once, whatever pace OM was keeping.
  useEffect(() => {
    const now = (): void => { if (document.visibilityState !== "hidden") for (const id of openRef.current) void rt.flush(id); };
    document.addEventListener("visibilitychange", now);
    globalThis.addEventListener("online", now);
    return () => { document.removeEventListener("visibilitychange", now); globalThis.removeEventListener("online", now); };
  }, [rt]);

  /** After Core closed an identity (ADR-0294) and the Beacon was cleared up: forget it on this device, then start again from the list that is left. */
  const forgetIdentity = useCallback(async (id: ProfileId, left: Unfinished): Promise<void> => {
    const othersHere = known.length - 1;
    const whose = (await leaving?.look().catch(() => undefined))?.whose ?? "mine";
    const friendTold = (await leaving?.leaveFriend(othersHere).catch(() => false)) ?? true;
    // Alerts serve one identity only, so they were this one's. Bounded: a browser without a working service worker never answers.
    if (boundAlerts !== undefined) await within(5000, boundAlerts.disable(), undefined);
    rt.closeProfile(id);
    drafts.forget(id);
    const wiped = await vault.deleteProfileVault(id);
    await registryRef.current.remove(id);
    leaving?.record(left, { othersHere, friendUntold: !friendTold, copyHere: !wiped.ok, whose });
    navigate(CHATS, { replace: true });
    await reloadKeepingDrafts(drafts); // the remaining identities (or first-run setup) start fresh
    if (!wiped.ok) throw new Error("vault not deleted");
  }, [rt, drafts, vault, boundAlerts, known, leaving]);
  const begin = useCallback((): void => {
    const id = newProfileId();
    rt.openProfile(id).then((ctx) => { setPending({ id, ctx }); }, () => { setError(true); });
  }, [rt]);

  // First run: an identity is created straight away. Later runs unlock the known identities, one at a time.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (initial.length === 0 && !pairing) begin();
  }, [initial, begin, pairing]);

  const makePair = useCallback(async (): Promise<void> => {
    for (const id of await registry.list()) { rt.closeProfile(id); if ((await vault.deleteProfileVault(id)).ok) await registry.remove(id); } // left by an interrupted attempt
    const ids = await makeTesterPair({ rt, vault, registry });
    const t = readTester();
    if (t !== null) writeTester({ ...t, paired: true });
    navigate(CHATS, { replace: true });
    setLandOn(ids[0]);
    setKnown(ids);
    setOpen(new Set(ids));
    setPairing(false);
  }, [rt, vault, registry]);
  const firstLocked = known.find((p) => !open.has(p));
  useIdleLock({ minutes: idle, enabled: pending === null && firstLocked === undefined && open.size > 0, onIdle: () => { void lockOpen(); } });
  if (error) return <Notice heading={t.coreFailed.heading} body={t.coreFailed.body} />;
  if (pairing) return <TesterWait work={makePair} />;
  if (pending !== null) {
    const restartRecovery = async (): Promise<void> => {
      await rt.dispatch({ kind: "CancelRecovery", ctx: pending.ctx, operationId: asOperationId(crypto.randomUUID()) });
      const devices = await rt.query({ kind: "GetDevices", ctx: pending.ctx });
      if (devices.devices.some((device) => device.isCurrent)) return;
      rt.closeProfile(pending.id);
      setPending(null);
      if ((await vault.deleteProfileVault(pending.id)).ok) begin(); else setError(true);
    };
    // What this person picked on "You already use OM", before the sign-in that made this device's Beacon.
    const chosen = relaySetup?.cloudflare?.chosen?.();
    const startWith = chosen === "separate" || chosen === "start_over" ? "new" as const : chosen;
    // The link of the other device was already taken, and this device uses the Beacon it names (ADR-0377).
    const existing = relaySetup?.existing;
    const linkRequest = known.length === 0 ? existing?.request() : undefined;
    return (
      <Onboard
        rt={rt} vault={vault} platform={platform} pending={pending} first={known.length === 0} allowJoin={connected && known.length === 0} onJoinRestart={() => { relaySetup?.cloudflare?.forgetChoice?.(); if (linkRequest !== undefined) { void existing?.leave(); return; } setPending(null); begin(); }} onRecoveryRestart={() => { relaySetup?.cloudflare?.forgetChoice?.(); void restartRecovery().catch(() => { setError(true); }); }} {...(connected || relaySetup === undefined ? {} : { relaySetup })} onCancel={() => { setPending(null); navigate({ kind: "settings", page: "menu" }, { replace: true }); }}
        {...(startWith === undefined ? {} : { startWith })} {...(linkRequest === undefined ? {} : { linkRequest })}
        onDone={(result) => {
          if (result.safetyCodePending !== null) savePendingSafetyCode(pending.id, result.safetyCodePending);
          if (result.inviteAccepted) { clearPendingInvite(); expectNewChat([]); }
          clearUseExisting();
          relaySetup?.cloudflare?.forgetChoice?.();
          if (result.recovered) relaySetup?.recovered?.();
          const joined = takeJoin();
          if (joined !== null) { writeGuest({ beacon: joined.beacon, since: Date.now(), name: joined.name }); forgetJoin(); }
          navigate(CHATS, { replace: true }); // first run can start at any address; the app proper starts at the root
          registryRef.current.add(pending.id).then(() => {
            existing?.finish(); // only now: until an account is on record here, an unfinished link means the Beacon is forgotten
            setLandOn(pending.id); // setup ends in this identity's Chats, not in the first identity's
            setKnown((k) => [...k, pending.id]);
            setOpen((o) => new Set(o).add(pending.id));
            setPending(null);
            if (!result.recovered) celebrate(); // setup is done: a small pop (ADR-UIUX-0028)
          }, () => { setError(true); });
        }}
      />
    );
  }
  if (firstLocked !== undefined) {
    return (
      <OnboardingFrame copy={onboardingCopy.frame} stepKey="unlock">
        <UnlockVault
          key={firstLocked} vault={vault} profileId={firstLocked} copy={unlockCopy} autoUnlock
          onUnlocked={() => { rt.openProfile(firstLocked).then(() => { setOpen((o) => new Set(o).add(firstLocked)); }, () => { setError(true); }); }}
        />
      </OnboardingFrame>
    );
  }
  if (known.length === 0) return <Starting />;
  return (
    <ProfileProvider client={rt} contexts={rt} store={store} {...((landOn ?? known[0]) === undefined ? {} : { initialProfileId: landOn ?? known[0] })}>
      {connected ? null : <p role="status" className="om-notice-bar">{t.providerStatus.none}</p>}
      <Connected rt={rt} vault={vault} drafts={drafts} searchKv={searchKv} platform={platform} capture={capture} callMedia={callMedia} quietAlerts={quietAlerts} beacon={beacon} onAddProfile={begin} forgetIdentity={forgetIdentity} {...(boundAlerts === undefined ? {} : { alerts: boundAlerts })} lockOpen={lockOpen} idle={idle} setIdle={setIdle} {...(boundHome === undefined ? {} : { home: boundHome })} {...(scopeFor === undefined ? {} : { scopeFor })} providerEnv={providerEnv} othersHere={known.length - 1} {...(leaving === undefined ? {} : { leaving })} />
    </ProfileProvider>
  );
}

interface ConnectedProps {
  readonly callMedia: CallMediaProvider | undefined;
  /** Stops closed-app alerts for these mailboxes (ADR-0311); `undefined` where alerts can't be quieted. */
  readonly quietAlerts: ((mailboxes: ReadonlySet<string>) => void) | undefined;
  readonly beacon: PresenceHost | undefined;
  readonly alerts?: AlertsServices;
  readonly rt: WebCoreClient; readonly vault: DeviceVault; readonly drafts: DraftStore; readonly searchKv: (profileId: ProfileId) => EncryptedKv; readonly platform: OnboardingPlatform & Pick<PlatformAdapter, "expressiveMedia" | "files" | "notificationRemoval">; readonly capture: ComposerCapture; readonly onAddProfile: () => void; readonly home?: HomeSettingsServices;
  readonly forgetIdentity: (id: ProfileId, left: Unfinished) => Promise<void>;
  readonly othersHere: number;
  readonly leaving?: Leaving;
  readonly providerEnv: ProviderEnv | undefined;
  readonly lockOpen: () => Promise<void>; readonly idle: IdleMinutes; readonly setIdle: (minutes: IdleMinutes) => void;
  readonly scopeFor?: ScopeFor;
}

/** The mailboxes of the chats muted now go to the push client, which stops closed-app alerts for them (ADR-0311). An empty set puts every one back. */
function quietMuted(rt: WebCoreClient, ctx: ProfileExecutionContext, muted: ReadonlySet<ConversationId>, quiet: (mailboxes: ReadonlySet<string>) => void): void {
  if (muted.size === 0) { quiet(new Set()); return; }
  rt.query({ kind: "GetConversationMailboxes", ctx, conversationIds: [...muted] }).then((boxes) => { quiet(new Set(boxes)); }, () => undefined);
}

/** OM's own starter stickers travel inside the app's code, so adding them needs no network (ADR-0474). */
async function starterPack(): Promise<Uint8Array> {
  const { default: url } = await import("../assets/om-starter.ompack?inline");
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
}

function Connected({ rt, callMedia, quietAlerts, beacon, vault, drafts, searchKv, platform, capture: composerTools, onAddProfile, forgetIdentity, home, alerts, lockOpen, idle, setIdle, scopeFor, providerEnv, othersHere, leaving }: ConnectedProps) {
  const registry = useMemo(() => createActionRegistry(), []);
  const expressiveHost = useMemo(() => {
    if (rt.describeExpressive === undefined) return undefined;
    const capability = platform.expressiveMedia();
    const files = platform.files();
    return { describe: rt.describeExpressive, starter: starterPack, gifs: commonsGifs(), ...(files.state === "unavailable" ? {} : { files: files.api }), readCached: rt.expressive.readCached.bind(rt.expressive), ...(capability.state === "unavailable" ? {} : { decoder: capability.api }) };
  }, [rt, platform]);
  // Without the groups module on this device, the first use fetches and verifies it and restarts the app onto it (ADR-0187).
  // The engineering module carries the group engine; never offer a switch to another module from that build.
  const groupsSetup = useMemo<GroupsSetup | undefined>(() => (!ROOMS_OFFERED || rt.groups.available() || scopeFor !== undefined ? undefined : {
    enable: async ({ newGroup }) => {
      const r = await prepareGroups();
      if (r.ok) { if (newGroup) rememberOpenNewGroup(); await reloadKeepingDrafts(drafts); }
      return r;
    },
  }), [rt, scopeFor, drafts]);
  const active = useActiveProfile();
  const capture = useCaptureContext();
  const activeId = active?.id ?? null;
  // One frozen context per selection: a new object each render would re-run every query effect.
  const ctx = useMemo<ProfileExecutionContext | null>(() => (activeId === null ? null : capture()), [activeId, capture]);
  // Raising this identity to Maximum switches outside GIF services off at once (ADR-0475), whether or not a picker is open.
  useEffect(() => {
    const off = (level: string): void => { if (level === "maximum" && ctx !== null) expressiveHost?.gifs.setEnabled(ctx.profileId, false); };
    if (ctx === null) return;
    const query = { kind: "GetPrivacyLevel", ctx } as const;
    const stop = rt.subscribe(query, off);
    void rt.query(query).then(off, () => undefined);
    return stop;
  }, [rt, ctx, expressiveHost]);
  const [resolved, setResolved] = useState(0);
  const token = usePendingInvite();
  const newChatAfter = useExpectedNewChat();
  // Chatting first on the inviter's service (ADR-0354): the bar waits an hour, sending waits a day. Reading always works.
  const [guestRec, setGuestRec] = useState(() => readGuest());
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (guestRec === null) return;
    const t = setInterval(() => { setClock(Date.now()); setGuestRec(readGuest()); }, 15_000);
    return () => { clearInterval(t); };
  }, [guestRec]);
  const guestStageNow = guestStage(guestRec, clock);
  const pending = useMemo(() => (activeId === null ? null : readPendingSafetyCode(activeId)), [activeId, resolved]);
  // A code Core no longer holds (already saved elsewhere, or the data was reset) is not worth offering.
  useEffect(() => {
    if (activeId === null || ctx === null || pending === null) return;
    let live = true;
    rt.query({ kind: "GetRecoveryKey", ctx, keyOperationId: pending }).then(
      (v) => { if (live && v === null) { clearPendingSafetyCode(activeId); setResolved((n) => n + 1); } },
      () => undefined,
    );
    return () => { live = false; };
  }, [rt, activeId, ctx, pending]);
  const lock = useMemo<LockServices | null>(
    () => (activeId === null ? null : createLockServices({ vault, profileId: activeId, passkeyUser: onboardingCopy.protect.passkeyUser, lockOpen, idleMinutes: () => idle, setIdleMinutes: setIdle })),
    [vault, activeId, lockOpen, idle, setIdle],
  );
  // Restoring a backup file brings channel keys into Core, so the channel store is made again after it.
  const [restored, setRestored] = useState(0);
  const backup = useMemo<BackupServices | null>(() => {
    if (ctx === null) return null;
    const base = createBackupServices({ rt, ctx });
    return { ...base, restore: async (file, password) => { const r = await base.restore(file, password); if (r.ok) setRestored((n) => n + 1); return r; } };
  }, [rt, ctx]);
  // Read when needed, not when the channel store is made: the name can be changed and alerts are set up later.
  const myName = useRef<string | undefined>(undefined);
  myName.current = active?.label;
  const channelAlerts = useRef(alerts);
  channelAlerts.current = alerts;
  const channels = useMemo<ChannelStore | undefined>(() => (!CHANNELS_ON || ctx === null || activeId === null || providerEnv === undefined ? undefined
    : createAppChannelStore({ rt, ctx, kv: createEncryptedKv(vault, { indexedDB: providerEnv.indexedDB }, activeId), env: providerEnv, origin: globalThis.location.origin, myName: () => myName.current, alerts: () => channelAlerts.current })),
  [rt, ctx, activeId, vault, providerEnv, restored]);
  const nearbyScan = useQrScanner(nearbyScannerCopy);
  // The storage pool (ADR-0419): off until turned on; once on, the copies owed are made when the app starts.
  const pool = useMemo<PoolService | undefined>(() => (ctx === null || activeId === null || providerEnv === undefined ? undefined
    : createAppPoolService({ rt, ctx, kv: createEncryptedKv(vault, { indexedDB: providerEnv.indexedDB }, activeId), env: providerEnv, direct: poolDirectFor(rt, ctx) })),
  [rt, ctx, activeId, vault, providerEnv]);
  useEffect(() => () => { pool?.close(); }, [pool]);
  useEffect(() => { void pool?.resume().catch(() => undefined); }, [pool]);
  const draftSync = useMemo<DraftSync | null>(
    () => (activeId === null ? null : { load: () => drafts.load(activeId), save: (conversation, text) => { drafts.set(activeId, conversation, text); }, loadSeen: () => drafts.loadSeen(activeId), saveSeen: (conversation, at) => { drafts.setSeen(activeId, conversation, at); }, loadScheduled: () => drafts.loadScheduled(activeId), saveScheduled: (items) => { drafts.setScheduled(activeId, items); },
      saveScheduledFiles: (itemId, files) => drafts.saveScheduledFiles(activeId, itemId, files), loadScheduledFiles: (itemId, count) => drafts.loadScheduledFiles(activeId, itemId, count),
      loadMuted: () => drafts.loadMuted(activeId), saveMuted: (conversation, until) => { drafts.setMuted(activeId, conversation, until); },
      loadPinned: () => drafts.loadPinned(activeId), savePinned: (conversation, pinned) => { drafts.setPinned(activeId, conversation, pinned); },
      loadUnread: () => drafts.loadUnread(activeId), saveUnread: (conversation, unread) => { drafts.setUnread(activeId, conversation, unread); },
      loadStarred: () => drafts.loadStarred(activeId), saveStarred: (key, starred) => { drafts.setStarred(activeId, key, starred); },
      loadEmoji: () => drafts.loadEmoji(activeId), saveEmoji: (history) => { drafts.setEmoji(activeId, history); },
      loadTopicAttention: () => drafts.loadTopics(activeId), saveTopicAttention: (conversationId, topicId, value) => { drafts.setTopic(activeId, conversationId, topicId, value); },
      loadNotes: () => drafts.loadNotes(activeId), saveNotes: (notes) => { drafts.setNotes(activeId, notes); },
      loadCallLog: () => drafts.loadCallLog(activeId), saveCallLog: (log) => { drafts.setCallLog(activeId, log); },
      loadAgent: () => drafts.loadAgent(activeId), saveAgent: (record) => { drafts.setAgent(activeId, record); },
      loadFolders: () => drafts.loadFolders(activeId), saveFolders: (folders) => { drafts.setFolders(activeId, folders); },
      loadArchived: () => drafts.loadArchived(activeId), saveArchived: (conversation, mark) => { drafts.setArchived(activeId, conversation, mark); },
      ...(quietAlerts === undefined || ctx === null ? {} : { onMutedNow: (muted: ReadonlySet<ConversationId>) => { quietMuted(rt, ctx, muted, quietAlerts); } }) }),
    [drafts, activeId, quietAlerts, rt, ctx],
  );
  // What follows the person to their other devices (ADR-0429): changes here are written to Core, and theirs are read back.
  const outerDisplay = useDisplay();
  const displayRef = useRef(outerDisplay);
  displayRef.current = outerDisplay;
  const synced = useMemo(() => (draftSync === null || activeId === null || ctx === null ? null : createSyncedPrefs({
    base: draftSync, client: rt, ctx,
    versions: { load: () => drafts.loadSynced(activeId), save: (versions) => { drafts.setSynced(activeId, versions); } },
    display: { get: () => displayRef.current?.value ?? readDisplay(), set: (next) => { displayRef.current?.set(next); } },
    localDrafts: new Set([NOTES_DRAFT_ID]),
  })), [draftSync, rt, ctx, activeId, drafts]);
  useEffect(() => synced?.start(), [synced]);
  const syncedDisplay = useMemo<DisplayServices | undefined>(() => (outerDisplay === undefined || synced === null ? outerDisplay
    : { value: outerDisplay.value, set: (next) => { synced.lookChanged(outerDisplay.value, next); outerDisplay.set(next); } }), [outerDisplay, synced]);
  // The search index at rest, sealed by this identity's vault (ADR-0208); gone with the identity.
  const searchStore = useMemo(() => (activeId === null ? null : createSearchStore(searchKv(activeId))), [searchKv, activeId]);
  // Opening OM clears its "New message" notice on this device (NotificationRemoval, UI_CORE_PLATFORM_CONTRACT).
  useEffect(() => clearNoticesWhenShown(platform), [platform]);
  const onAllRead = useCallback(() => { clearNotice(platform); }, [platform]);
  const settingsServices = useMemo(() => (ctx === null ? null : {
    client: rt, registry, ctx, reportForm: privateReportForm,
    ...mapsOf(globalThis.navigator),
    // Only a client built with a direct-transfer driver (a transport exists, D120) offers files straight to a device and "Send again" (D112); the web app passes none today.
    ...(rt.directDriver === undefined ? {} : { directChannel: true, sendAgain: rt.directDriver.sendAgainFor(ctx) }),
  }), [rt, registry, ctx, platform]);
  // Engineering entry only: the scoped services for this identity, bound to its captured context.
  const scoped = useMemo<EngineeringServices>(() => (ctx === null || scopeFor === undefined ? {} : scopeFor(ctx)), [ctx, scopeFor]);
  // Settings > Import and export (ADR-0342): over the release module's archive command, this identity's own chats through the public
  // Core queries, and the browser's own picker and download. The engineering entry brings its own over the scope module.
  const portability = useMemo<PortabilityService | undefined>(() => scoped.portability ?? (ctx === null || rt.history === undefined ? undefined
    : createPortabilityService({ ctx, engine: rt.history, files: createBrowserFileHost(), history: createCoreHistorySource({ ctx, client: rt }) })),
  [scoped.portability, ctx, rt]);
  const nearby = useMemo(() => withNearbyScanner(scoped.nearby, nearbyScan.scanQr), [scoped.nearby, nearbyScan.scanQr]);
  // Online and last seen (ADR-0403): only with a provider that can ask a Beacon.
  const presence = useMemo(() => (beacon === undefined || ctx === null ? undefined : createPresenceFeed(rt, ctx, beacon)), [beacon, rt, ctx]);
  useEffect(() => presence?.start(), [presence]);
  const keepFile = useMemo(() => (pool === undefined ? undefined : {
    on: () => pool.getSnapshot().view?.on === true,
    keep: (messageId: string, count: number) => pool.keep(messageId, count),
  }), [pool]);
  const shellServices = useMemo(() => (settingsServices === null || (nearby === undefined && scoped.typing === undefined && presence === undefined && keepFile === undefined) ? settingsServices
    : { ...settingsServices, ...(nearby === undefined ? {} : { nearby }), ...(scoped.typing === undefined ? {} : { typing: scoped.typing }), ...(presence === undefined ? {} : { presence }), ...(keepFile === undefined ? {} : { keepFile }) }), [settingsServices, nearby, scoped.typing, presence, keepFile]);
  // Words that came from another device are not typing, so they send no typing hint.
  const screenServices = useMemo(() => {
    const typing: TypingService | undefined = shellServices !== null && "typing" in shellServices ? shellServices.typing as TypingService | undefined : undefined;
    if (shellServices === null || typing === undefined || synced === null) return shellServices;
    return { ...shellServices, typing: { prefs: () => typing.prefs(), set: (prefs, ticket) => typing.set(prefs, ticket), done: (id) => { typing.done(id); }, watch: (id, seen) => typing.watch(id, seen), input: (id) => { if (!synced.fromElsewhere(id)) typing.input(id); } } satisfies TypingService };
  }, [shellServices, synced]);
  // Once Core closed this identity, its own page clears up on the Beacon and then wipes it here (ADR-0377 decision 3). A closed identity that
  // is still on this device (the page was reloaded half way) goes back to that page.
  const [closing, setClosing] = useState<ProfileId | null>(null);
  const onIdentityClosed = useCallback((): void => { setClosing(activeId); }, [activeId]);
  useEffect(() => {
    if (activeId === null || ctx === null) return;
    let live = true;
    rt.pendingOperations(ctx).then((ops) => { if (live && ops.some((o) => o.intentKind === "CloseIdentity" && o.outcome.kind === "Committed")) setClosing(activeId); }, () => undefined);
    return () => { live = false; };
  }, [rt, ctx, activeId]);
  const closePorts = useMemo<ClosePorts | null>(() => (activeId === null || ctx === null ? null : {
    flush: () => rt.flush(activeId),
    unsent: () => rt.unsent(ctx),
    unconnected: async () => (await rt.query({ kind: "GetConversationList", ctx })).filter((c) => c.relationship !== "active").length,
    channels: async () => {
      if (channels === undefined) return [];
      if (!channels.getSnapshot().ready) await channels.resume();
      return channels.getSnapshot().channels.filter((c) => c.own).map((c) => c.id);
    },
    removeChannel: async (id) => (await channels?.remove(id))?.problem === undefined,
    endDevices: () => leaving?.endDevices(othersHere) ?? Promise.resolve({ ended: 0, failed: 0, unread: false, unsure: 0 }),
    retireQueues: () => rt.purgeClosedIdentity(ctx),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  }), [rt, ctx, activeId, channels, leaving, othersHere]);
  const finishClosing = useCallback((left: Unfinished): Promise<void> => (activeId === null ? Promise.resolve() : forgetIdentity(activeId, left)), [activeId, forgetIdentity]);
  const deleting = useMemo(() => (leaving === undefined ? undefined : { othersHere, beaconUse: leaving.look }), [leaving, othersHere]);
  if (activeId === null || ctx === null || lock === null || backup === null || synced === null || searchStore === null || settingsServices === null || screenServices === null) return <Text>{t.loading}</Text>;
  if (closing === activeId && closePorts !== null) return <ClosingProfile key={activeId} ports={closePorts} onReady={finishClosing} />;
  const resolve = (): void => { clearPendingSafetyCode(activeId); setResolved((n) => n + 1); };
  return (
    <>
    <DeviceNotices services={settingsServices} copy={devicesCopy} />
    <DisplayContext.Provider value={syncedDisplay}>
    <Shell
      key={`${activeId}:${ctx.generation}`} services={screenServices} expressiveHost={expressiveHost} callDriver={rt.calls} groupCallDriver={rt.groupCalls} callMedia={callMedia} {...(groupsSetup === undefined ? {} : { groupsSetup })} capture={composerTools} onAddProfile={onAddProfile} onIdentityClosed={onIdentityClosed} {...(deleting === undefined ? {} : { deleting })} lock={lock} backup={backup} {...(pool === undefined ? {} : { pool, poolScan: nearbyScan.scanQr })} channels={channels} {...(alerts === undefined ? {} : { alerts })} draftSync={synced.sync} onAllRead={onAllRead} searchStore={searchStore} invite={{ platform, renderQr: (payload) => <QrCode payload={payload} />, shareLink }} {...(home === undefined ? {} : { home })} {...(scoped.plugins === undefined ? {} : { plugins: scoped.plugins })} {...(portability === undefined ? {} : { portability })}
      guest={{ active: guestRec !== null, onSwitched: markUseExisting, stage: guestStageNow, replied: guestRec?.replyAt !== undefined, ...(guestRec?.closesAt === undefined ? {} : { closesAt: guestRec.closesAt }), onFinished: () => { clearGuest(); setGuestRec(null); }, onReply: (at) => { const g = readGuest(); if (g !== null && g.replyAt === undefined) { const next = { ...g, replyAt: at }; writeGuest(next); setGuestRec(next); } } }}
      incoming={{ token, newChatAfter, autoAccept: guestRec !== null, onAccepted: (known) => { clearPendingInvite(); expectNewChat(known); }, onDeclined: clearPendingInvite, onNewChatOpened: clearExpectedNewChat }}
      {...(pending === null ? {} : { safetyCode: { keyOperationId: pending, platform, onResolved: resolve } })}
    />
    </DisplayContext.Provider>
    {nearbyScan.dialog}
    </>
  );
}

interface OnboardProps { readonly onCancel: () => void; readonly rt: WebCoreClient; readonly vault: DeviceVault; readonly platform: OnboardingPlatform; readonly pending: { readonly id: ProfileId; readonly ctx: ProfileExecutionContext }; readonly first: boolean; readonly allowJoin: boolean; readonly onJoinRestart: () => void; readonly onRecoveryRestart: () => void; readonly relaySetup?: RelaySetupServices; readonly onDone: (result: OnboardingResult) => void; readonly startWith?: "link" | "recover" | "new"; readonly linkRequest?: DeviceLinkRequest }

function Onboard({ rt, vault, platform, pending, first, allowJoin, onJoinRestart, onRecoveryRestart, relaySetup, onDone, onCancel, startWith, linkRequest }: OnboardProps) {
  const linkScan = useQrScanner(deviceScannerCopy);
  const approvalScan = useQrScanner(recoveryScannerCopy);
  const token = usePendingInvite();
  // Whoever opened a group link (ADR-0373) goes straight into setup too: the link is held for this tab and shown once OM is ready.
  const groupLink = usePendingGroupLink();
  // The very first run opens with the landing page; adding a further identity, or opening an invite link, goes straight into setup.
  // Setting up the delivery service restarts the app against it, and the Cloudflare sign-in returns to this page (or reloads it into a newer
  // version first, then starts the sign-in by itself): the person has already seen the landing page by then.
  const [started, setStarted] = useState(!first || wantsExisting() || token !== null || groupLink !== null || relayJustConnected() || relaySetup?.cloudflare?.isReturn() === true || relaySetup?.cloudflare?.startPending?.() === true);
  const registry = useMemo<ActionRegistry>(() => createActionRegistry(), []);
  const [homeScreenFirst, setHomeScreenFirst] = useState(() => !started && first && token === null && groupLink === null && !homeScreenFirstSkipped() && isAndroidBrowserTab()); // never in the middle of a setup
  // iPhone and iPad in a browser: setup happens only in the Home Screen app, invited or not (ADR-UIUX-0029). A setup already under way finishes.
  const [iosTab] = useState(() => first && isIosBrowserTab() && !homeScreenFirstSkipped() && !wantsExisting() && !relayJustConnected() && relaySetup?.cloudflare?.isReturn() !== true && relaySetup?.cloudflare?.startPending?.() !== true);
  const { theme, feel } = useTheme();
  // An invite that came with a guest pass opens a one-field join screen instead of the landing page and setup (ADR-0354).
  const joinHost = getJoinHost();
  // So does a group link with guest places (ADR-0453): join on the sharer's Beacon first, then ask to join the group.
  const groupHost = token === null && groupLink !== null && joinHost !== undefined && getPendingGroupPasses().length > 0 ? joinHost.group(groupLink) : null;
  const passes = token !== null ? [getPendingInviteExtras().pass].filter((p) => p !== null) : groupHost === null ? [] : getPendingGroupPasses();
  const pass = passes[0] ?? null;
  // The Cloudflare sign-in comes back to a page loaded afresh. The Join screen has no sign-in, so a pass holder with one under way had chosen "Set up on my own instead".
  const [normalSetup, setNormalSetup] = useState(() => pass !== null && (choseOwnSetup(pass) || relaySetup?.cloudflare?.isReturn() === true || relaySetup?.cloudflare?.startPending?.() === true));
  const [joinedAs] = useState(() => takeJoin()?.name);
  const inviterBeacon = token !== null && joinHost !== undefined ? joinHost.beacon(token) : (groupHost?.beacon ?? null);
  const joinMode = first && relaySetup !== undefined && joinHost !== undefined && pass !== null && inviterBeacon !== null && !normalSetup && joinedAs === undefined;
  // "Use my existing OM" (ADR-0377 decision 4): asked before anything is made, or after the new account was closed for it.
  const [useExisting, setUseExisting] = useState(() => first && wantsExisting());
  const playfulLines = loadingLines[theme.loader ?? "calm"];
  const waitingLines = useMemo(() => (feel === "focus" ? [] : mixLines(ownershipLines, playfulLines, 3)), [playfulLines, feel]); // setup takes up to a minute: mostly why OM is good, a few playful ones
  const waitingServices = useMemo(() => (relaySetup === undefined ? undefined : { ...relaySetup, waitingLines }), [relaySetup, waitingLines]);
  if (iosTab && started) {
    const invited = token !== null || pass !== null ? { name: getPendingInviteExtras().name } : undefined;
    return (
      <IosHomeScreen
        copy={iosHomeScreenCopy} frame={onboardingCopy.frame} invited={invited} link={openedLink()} address={window.location.href}
        kind={isIosTooOld() ? "too-old" : isIosInAppBrowser() ? "in-app" : "steps"}
        copyText={(text) => navigator.clipboard.writeText(text).then(() => true, () => false)}
      />
    );
  }
  if (joinMode && !useExisting) {
    return (
      <JoinInvite
        copy={groupHost === null ? joinInviteCopy : joinGroupCopy} frame={onboardingCopy.frame} inviter={groupHost === null ? getPendingInviteExtras().name : groupHost.name}
        onNormalSetup={() => { markOwnSetup(pass); setNormalSetup(true); }} footer={<PlayOffer />}
        // Nothing is made and no guest place is taken: the other device's link names the Beacon. The invitation is kept, and shown once this device is linked.
        {...(relaySetup.existing === undefined ? {} : { onOtherDevice: () => { setUseExisting(true); } })}
        onJoin={async (name) => {
          rememberJoin(name, inviterBeacon);
          // A group link carries several places; a used one answers `full`, so the next is tried.
          let r: Awaited<ReturnType<typeof joinHost.join>> = "full";
          for (const place of passes) {
            r = await joinHost.join(inviterBeacon, place);
            if (r !== "full") break;
          }
          if (r === "full") { forgetJoin(); return "full"; }
          if (r !== "joined" || !(await joinHost.save(inviterBeacon))) { forgetJoin(); return "failed"; }
          joinHost.reconnect();
          return "joined";
        }}
      />
    );
  }
  if (!started) return <Landing onGetStarted={() => { setStarted(true); }} installSlot={<><InstallAffordance /><PlayOffer /></>} {...(first && (isIosHomeScreenApp() || hostBridge() !== undefined) ? { underStart: <PasteInvite onOpened={() => { setStarted(true); }} /> } : {})} />;
  // An Android browser tab is offered the Home Screen too, and can carry on (ADR-UIUX-0022).
  if (homeScreenFirst) return <AndroidHomeScreenFirst onDone={() => { skipHomeScreenFirst(); setHomeScreenFirst(false); }} />;
  // ADR-0376: everyone who reaches setup sees the same words; someone who came by a link is also still told who invited them.
  const invitedBy = token !== null || (pass !== null && groupHost === null) ? joinInviteCopy.heading(getPendingInviteExtras().name) : groupLink !== null ? joinInviteCopy.groupHeading : undefined;
  // ADR-0186: nobody starts without a delivery service of their own, not even someone who opened an invite link.
  if (first && waitingServices !== undefined) return (
    <>
      <RelaySetup services={waitingServices} linkPage={{ copy: useExisting && joinMode ? { ...joinCopy, cancel: useExistingCopy.toInvite } : joinCopy, scanQr: linkScan.scanQr }} copy={onboardingCopy.relay} frame={onboardingCopy.frame} platform={platform} registry={registry} ctx={pending.ctx} explainer={beaconExplainerCopy} {...(useExisting ? { existingFirst: { onLeave: () => { clearUseExisting(); setUseExisting(false); } } } : {})} {...(invitedBy === undefined ? {} : { invitedBy })} />
      {linkScan.dialog}
    </>
  );
  return (
    <>
      <OnboardingFlow
        key={pending.id} client={rt} registry={registry} ctx={pending.ctx} vault={vault} platform={platform} copy={onboardingCopy}
        scanLinkQr={linkScan.scanQr} scanApprovalQr={approvalScan.scanQr} incomingInvite={first && linkRequest === undefined ? token : null}
        allowJoin={allowJoin} onJoinRestart={onJoinRestart} onRecoveryRestart={onRecoveryRestart}
        skipWelcome {...(linkRequest === undefined ? {} : { linkRequest })} {...(startWith === undefined ? {} : { startWith })} {...(joinedAs === undefined ? {} : { joinedAs })} onDone={onDone} {...(first ? {} : { addingIdentity: { backLabel: t.backToSettings, onBack: onCancel } })}
      />
      {linkScan.dialog}
      {approvalScan.dialog}
    </>
  );
}
