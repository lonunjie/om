import type { CallMediaProvider } from "@om/provider-http";
// The connected application shell shared by the production Core composition and the dev/e2e entries: conversation
// list, requests, conversation view, composer, Settings > Devices / Recovery. It only talks to a CoreClient.
import { hostBridge } from "@om/web-platform";
import type { PickedFile } from "@om/platform-api";
import { channelOfRow, useChannelSurface } from "../channels/screens";
import { ChannelSetting } from "../channels/choices";
import { channelPrefs } from "../channels/prefs";
import { setPendingChannel, usePendingChannel } from "../channels/pendingChannel";
import { setPendingGroupLink, usePendingGroupLink } from "../invite/pendingGroupLink";
import { parseGroupLink, webGroupLink } from "../invite/groupLink";
import { askGroupPasses, groupPassesFor, groupPassesVersion, watchGroupPasses } from "../join/guest";
import { parseChannelLink, parsePosterLink } from "../channels/link";
import type { ChannelStore } from "../channels/types";
import { useIncomingShare, type IncomingShare, type ShareStore } from "../share/incomingShare";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode, useSyncExternalStore } from "react";
import { asConversationId, asGroupId, parseInviteLink, type ConversationId, type ConversationSummary, type MessageId, type OperationId } from "@om/platform-api";
import {
  AlertsScreen, CallTimelineLine, CallsView, callsInChat, FilesView, PeopleView, useAlertsRefresh, AppShell, Avatar, Button, Composer, ConnectedProfileSwitcher, ProfileSwitcher, ConversationList, ConversationView, EmojiUseContext, DevicesScreen, ProtectionScreen, HomeFacts, HomeScreen, Icon, IconButton, LiveRegion, Omnibar, OmnibarTrigger, RecoveryScreen, Sheet, Text, useActiveProfile, useLayoutMode, useLocalSearch,
  type IconName, type OmniEntry, scoreEntry, useProfiles, useConversationDigests, shownName, contactCollisions, newestFirst,
  BotChatStart, CommunityList, GroupBots, isBotChat, isBotLink, roomScopeApiOf, GroupChat, GroupComposer, GroupInvites, GroupLinkJoin, GroupRejoinRequests, GroupStatus, HeldGroupInvites, NewGroup, type NewGroupDraft, digestOfGroup, groupAddedAt, groupApiOf, communitiesOf, useGroupEvents, useGroups, useHeldGroupInvites,
  AcceptInvite, FindByAddress, InviteFirst, MyAddress, ReconnectContacts, RecoveryKeyStep, useLiveQuery, useConversationList, type ConversationServices, type HomeSettingsServices, type InviteSeed, type OnboardingPlatform, heldFile, type EmojiHistory,
} from "@om/ui";
import { useEmojiUse } from "./useEmojiUse";
import { OmMark, useScheduledSender } from "@om/ui";
import { PhotoPicker, PhotoSourceContext, type PreparedPhoto } from "@om/ui";
import { GuestPhotoCard, photoCardDue, snoozePhotoCard, useMyPhoto, usePhotoCache } from "./photos";
import { BeaconList, BeaconUpdate, FreeUse, MoreServices, PluginSettings, Portability, type BeaconListServices, type BeaconUpdateServices, type FreeUseServices, type SecretCopyResult } from "@om/ui";
import { useReadReceipts } from "./useReadReceipts";
import { LiveSharing } from "./LiveSharing";
import { useStatusArea } from "./useStatusArea";
import { ContactSharingSetting, ForwardingSetting, HeadingShift, LinkPreviewSetting, PhotoSetting, ChatWallpaperLayer, PresenceSetting, ReadReceiptsSetting, useCelebrateNew } from "@om/ui";
import { MessageSoundSetting, NotificationTypes } from "./NotificationTypes";
import { useMessageSound } from "./messageSound";
import { attentionPrefix, followedThroughMute, heardTimes, readAttention } from "./topicAttention";
import { mentionTimes, mentionedChats } from "./mentionMarks";
import { titleWithCount, useAppBadge, useUnreadCount, useWindowHidden } from "./useUnreadTitle";
import { useFileDrop } from "./useFileDrop";
import { quietSet, readNotifyTypes, writeNotifyTypes, type NotifyTypes } from "./notifyPrefs";
import { diagLog } from "./diagLog";
import { readLinkPreviews, writeLinkPreviews } from "./linkPreviewPrefs";
import { readAutoShowPhotos, writeAutoShowPhotos } from "./photoPrefs";
import { useWallpapers } from "./wallpapers";
import type { EncryptedKv } from "@om/platform-api";
import { mutedAt, nextMuteEnd, type MuteControl, type TopicAttentionControl, type MutedUntil } from "@om/ui";
import { BlockRow, pinnedFirst, type OrganizeControl } from "@om/ui";
import { StarredList, starKey, type StarControl } from "@om/ui";
import { MAX_NOTES, NOTES_DRAFT_ID, NotesScreen, type Note } from "@om/ui";
import type { CallLog } from "@om/ui";
import { ChatFoldersSheet, EditFoldersSheet, FolderBar, inFolder, type ChatFolder } from "@om/ui";
import { archiveChanges, archiveMark, splitArchived, type ArchiveControl, type ArchivedMarks } from "@om/ui";
import type { AlertsServices, ComposerCapture, ExpressiveHost, PluginsService, PortabilityService, ReplyTarget, ScheduleControl, ScheduledItem, SearchStore, StagedItem } from "@om/ui";
import { appStrings as t, callCopy, discoveryCopy, conversationCopy, omnibarCopy, onboardingCopy, devicesCopy, guestDevicesCopy, useExistingCopy, scannerCopy, homeCopy, beaconCallsCopy, beaconListCopy, beaconStorageCopy, beaconRepairCopy, beaconUpdateCopy, freeUseCopy, protectionCopy, alertsCopy, appAlertsCopy, recoveryCopy, reconnectCopy, approveRecoveryCopy, lostDevicesCopy, replaceRecoveryCopy, shellLabels, switcherLabels, groupsCopy, groupsKeywords, groupsLoadCopy, expressiveCopy, pluginsCopy, portabilityCopy, madeOfCopy, supportCopy, channelsCopy, destinationCopy, callLogCopy } from "../copy/en";
import { chosenLanguage } from "../i18n/i18n";
import { QrCode } from "../qr/QrCode";
import { useQrScanner } from "../qr/Scanner";
import { QrArea } from "../qr/QrArea";
import { CopyNotice } from "../CopyNotice";
import { CHATS, placeTitle, placeUrl, usePlace, type Place, type SettingsPage, type SettingsSection } from "../route/place";
import { ALL_PAGES, MAIN_LIST, SETTINGS_REGISTRY, sectionsOf, settingEntry, type SettingKey, type SettingsPageId } from "./settingsRegistry";
import { AgentSendApproval, AgentSettings } from "./agent/AgentSettings";
import type { AgentRecord } from "./agent/record";
import { useAgentHost } from "./agent/useAgentHost";
import { SettingsPassProvider, Tiered, passOfTier, type SettingsPass } from "./settingsTiers";
import { Diagnostics, EditAllSettings, type RawValue, type RawValues } from "./AdvancedScreen";
import { AboutApp } from "./AboutScreen";
import { RequestsOnTop, RequestsPage, useRequests } from "./RequestsArea";
import { BeaconSees, StorageUsed } from "./SettingsInfo";
import { useInstall } from "../install/useInstall";
import { SystemAlerts } from "./SystemAlerts";
import { APPEARANCES, DENSITIES, FEELS, MOTIONS, TEXT_SIZES, WALLPAPERS, type DisplayPrefs } from "./displayPrefs";
import "./shell.css";
import { HelpScreen } from "./HelpScreen";
import { MadeOf, SupportOm } from "./SupportScreen";
import { DeleteIdentityScreen } from "./DeleteIdentityScreen";
import type { BeaconUse } from "./leaving";
import { BackupScreen } from "./BackupScreen";
import { StoragePoolScreen } from "./StoragePoolScreen";
import type { PoolService } from "../pool/service";
import type { BackupServices } from "./backupServices";
import { LockScreen } from "./LockScreen";
import { DisplayScreen, useDisplay } from "./DisplayScreen";
import { GroupsGate, type GroupsSetup } from "./GroupsGate";
import { ROOMS_OFFERED } from "./roomsRelease";
import { CALLS_ON, GROUP_CALLS_ON } from "./canary";
import { takeOpenNewGroup } from "./loadCore";
import type { LockServices } from "./lockServices";
import type { CallDriver, GroupCallDriver } from "@om/core-wasm";
import { useCallLog } from "./useCallLog";
import { useCalls } from "./useCalls";
import { addBusyProbe } from "../sw/busy";
import { CallHost } from "./CallHost";
import { GuestBar } from "../join/GuestBar";
import { sendAnyway } from "./queueHost";
import { GuestsList } from "../join/GuestsList";
import { AlertsAsk } from "./AlertsAsk";
import { setInviterName, type GuestStage } from "../join/guest";
import { RoomCallHost } from "./RoomCallHost";
import { useGroupCall } from "./useGroupCall";

/** Finding people by name@domain (ADR-0290): on by the operator's decision of 2026-12-12; a build made with VITE_OM_DISCOVERY=0 leaves it out. */
const DISCOVERY = import.meta.env.VITE_OM_DISCOVERY !== "0";

const useCallSurface = CALLS_ON ? useCalls : () => undefined;
const useGroupCallSurface = GROUP_CALLS_ON ? useGroupCall : () => undefined;

const TAB_ICONS = { calls: "phone", people: "users", files: "file" } as const;

/** The display-once safety code Core still holds: setup did not ask for it (ADR-0111), so the shell offers it on the user's time. */
export interface SafetyCodeOffer {
  readonly keyOperationId: OperationId;
  readonly platform: OnboardingPlatform;
  /** Called once Core has accepted the confirmation, or when the code is no longer available. */
  readonly onResolved: () => void;
}

/** Keeps unsent drafts on this device (encrypted), so locking or reloading does not lose them. */
export interface DraftSync {
  readonly load: () => Promise<ReadonlyMap<ConversationId, string>>;
  readonly save: (conversationId: ConversationId, text: string) => void;
  /** When each chat was last shown on this device, so the list can count what arrived since. Without it nothing is marked unread. */
  readonly loadSeen?: () => Promise<ReadonlyMap<ConversationId, number>>;
  readonly saveSeen?: (conversationId: ConversationId, at: number) => void;
  /** Device-local scheduled send (ADR-0224). Without it no scheduling is offered. */
  readonly loadScheduled?: () => Promise<readonly ScheduledItem[]>;
  readonly saveScheduled?: (items: readonly ScheduledItem[]) => void;
  readonly saveScheduledFiles?: (itemId: string, files: readonly Uint8Array[]) => Promise<boolean>;
  readonly loadScheduledFiles?: (itemId: string, count: number) => Promise<readonly Uint8Array[] | null>;
  /** Chats muted on this device (ADR-0311): until when, in ms (`MUTE_ALWAYS` for until turned back on). Without them no mute is offered. */
  readonly loadMuted?: () => Promise<MutedUntil>;
  readonly saveMuted?: (conversationId: ConversationId, until: number | null) => void;
  /** Told the chats muted now, at load, on each change and when a mute ends by itself (the host stops closed-app alerts for them). */
  readonly onMutedNow?: (muted: ReadonlySet<ConversationId>) => void;
  /** Chats archived on this device (ADR-0316) and their marks. Without them no archive is offered. */
  readonly loadArchived?: () => Promise<ArchivedMarks>;
  /** `byItself`: the list did it (a new message), not the person. */
  readonly saveArchived?: (conversationId: ConversationId, mark: number | null, byItself?: boolean) => void;
  /** Chats pinned, and chats marked unread, on this device (ADR-0384). Without them neither is offered. */
  readonly loadPinned?: () => Promise<ReadonlySet<ConversationId>>;
  readonly savePinned?: (conversationId: ConversationId, pinned: boolean) => void;
  readonly loadUnread?: () => Promise<ReadonlySet<ConversationId>>;
  readonly saveUnread?: (conversationId: ConversationId, unread: boolean) => void;
  /** Starred messages on this device as `starKey` strings (ADR-0385). Without them no star is offered. */
  /** The emoji this person reacts with (ADR-UIUX-0025). Without them only the common ones are offered. */
  readonly loadEmoji?: () => Promise<EmojiHistory>;
  readonly saveEmoji?: (history: EmojiHistory) => void;
  readonly loadStarred?: () => Promise<ReadonlySet<string>>;
  readonly saveStarred?: (key: string, starred: boolean) => void;
  /** Group topics followed or muted (ADR-0434), as `readAttention` reads them. Without them neither is offered. */
  readonly loadTopicAttention?: () => Promise<ReadonlySet<string>>;
  readonly saveTopicAttention?: (conversationId: ConversationId, topicId: string, value: "follow" | "mute" | null) => void;
  /** This device's call history (ADR-0432). Without them it lasts until the app closes. */
  readonly loadCallLog?: () => Promise<CallLog>;
  readonly saveCallLog?: (log: CallLog) => void;
  /** This device's agent connection record (ADR-0421). Without them no agent access is offered. */
  readonly loadAgent?: () => Promise<AgentRecord>;
  readonly saveAgent?: (record: AgentRecord) => void;
  /** Notes to self on this device (ADR-0397). Without them the entry is not offered. */
  readonly loadNotes?: () => Promise<readonly Note[]>;
  readonly saveNotes?: (notes: readonly Note[]) => void;
  /** Folders of chats on this device (ADR-0386). Without them no folders are offered. */
  readonly loadFolders?: () => Promise<readonly ChatFolder[]>;
  readonly saveFolders?: (folders: readonly ChatFolder[]) => void;
  /** Told when another of the person's devices changed something here (ADR-0429): read the lists again. Drafts that changed come with it. */
  readonly onRemote?: (listener: (drafts: ReadonlyMap<ConversationId, string>) => void) => () => void;
}

const NO_STAGED: readonly StagedItem[] = [];

export interface ShellProps {
  readonly services: ConversationServices;
  /** What another app shared to OM (ADR-0364); the page's own inbox when absent. */
  readonly shareStore?: ShareStore;
  readonly callDriver?: CallDriver | undefined;
  /** Room calls (ADR-0300), present where the build turned group calls on. */
  readonly groupCallDriver?: GroupCallDriver | undefined;
  readonly callMedia?: CallMediaProvider | undefined;
  /** Present while this device has not loaded the groups module: groups are then offered, and the first use fetches it (ADR-0187). */
  readonly groupsSetup?: GroupsSetup;
  /** What this device can attach or record. Each control is offered only where it exists. */
  readonly capture?: ComposerCapture;
  /** Channels (ADR-0365) of this identity, where the host offers them. */
  readonly channels?: ChannelStore | undefined;
  /** Extra content under the Devices screen (dev harness only). */
  readonly devicesExtra?: ReactNode;
  readonly expressiveHost?: ExpressiveHost | undefined;
  readonly richTextFor?: ComponentProps<typeof ConversationView>["richTextFor"];
  /** Offers "Add identity" next to the profile switcher when provided. */
  readonly onAddProfile?: () => void;
  /** After Core closed the active identity (ADR-0294): retire its Home queues and wipe it from this device. */
  readonly onIdentityClosed?: () => void;
  /** For the same page: other profiles on this device, and who uses the person's Beacon (ADR-0377 decision 3). */
  readonly deleting?: { readonly othersHere: number; readonly beaconUse: () => Promise<BeaconUse | undefined> };
  /** Settings > Your Home, when the host can configure its Home (the production entry; not the dev harness). */
  readonly home?: HomeSettingsServices & { readonly freeUse?: FreeUseServices; readonly update?: BeaconUpdateServices; readonly repair?: BeaconUpdateServices; readonly calls?: BeaconUpdateServices; readonly storage?: BeaconUpdateServices; readonly beacons?: BeaconListServices };
  readonly safetyCode?: SafetyCodeOffer;
  /** Settings > Lock, when the host can read how this device opens OM (the production entry). */
  readonly lock?: LockServices;
  /** Settings > Backup file, when the host can save and restore one (the production entry). */
  readonly backup?: BackupServices;
  /** The storage pool (ADR-0419); absent where the host has none. */
  readonly pool?: PoolService;
  /** The camera for connecting the person's own devices (ADR-0466). */
  readonly poolScan?: () => Promise<string | null>;
  /** Settings > Alerts: a notice when OM is closed (ADR-0210), when the host can offer it (the production entry). */
  readonly alerts?: AlertsServices;
  /** What you did on another of your devices left nothing unread here: the host closes its "New message" notice (ADR-0408). */
  readonly onAllRead?: () => void;
  /** This identity's own sealed store for wallpapers chosen on this device (ADR-0394). */
  readonly wallpaperKv?: EncryptedKv;
  /** Settings > Plugins, only from the engineering entry over the engineering Core (ADR-0268, ADR-0299); no release host supplies it. */
  readonly plugins?: PluginsService;
  /** Settings > Import and export (history archives), only from the engineering entry (ADR-0299); no release host supplies it. */
  readonly portability?: PortabilityService;
  /** Where drafts are kept between visits (the production entry); without it they last until the page closes. */
  readonly draftSync?: DraftSync;
  /** Where the search index is kept at rest, sealed by the identity's vault (ADR-0208); without it the index lasts until the screen goes away. */
  readonly searchStore?: SearchStore;
  /** With it, an empty Chats list is the invite-first screen instead of a dead end (UI_UX_SYSTEM: first run and invitations). */
  readonly invite?: { readonly platform: OnboardingPlatform; readonly renderQr: (payload: string) => ReactNode; readonly shareLink?: (coreLink: string) => string };
  /** An invitation link that was opened here, and the chat it is expected to add. */
  /** Chatting first on the inviter's service (ADR-0354): a bar after an hour, and sending waits after a day. */
  readonly guest?: { /** Still on a friend's Beacon. */ readonly active: boolean; /** The new account was closed to use another OM (ADR-0377 decision 4). */ readonly onSwitched: () => void; readonly stage: GuestStage; readonly onFinished: () => void; /** The inviter wrote back for the first time (the bar then waits one hour of use). */ readonly replied: boolean; readonly onReply: (at: number) => void; /** The guest place ends (unix seconds, R-266): the bar shows at once and says by when. */ readonly closesAt?: number };
  readonly incoming?: {
    /** The opened link's token: the shell asks "Accept this invite?" until it is accepted or declined. */
    readonly token: string | null;
    /** The chats that existed when an invite was accepted: the first chat not among them is opened. Null: none expected. */
    readonly newChatAfter: readonly string[] | null;
    readonly onAccepted: (knownChats: readonly string[]) => void;
    readonly onDeclined: () => void;
    readonly onNewChatOpened: () => void;
    /** Joined through an invitation (ADR-0354): the person already said yes on the join screen, so the invite is accepted on its own. */
    readonly autoAccept?: boolean;
  };
}

/** Gives every avatar under the shell its contact's photo, when they shared one (ADR-0357). */
export function Shell(props: ShellProps) {
  const photos = usePhotoCache(props.services);
  const emoji = useEmojiUse(props.draftSync);
  return <PhotoSourceContext.Provider value={photos}><EmojiUseContext.Provider value={emoji}><ShellBody {...props} /></EmojiUseContext.Provider></PhotoSourceContext.Provider>;
}

function ShellBody({ services, shareStore, callDriver, groupCallDriver, callMedia, groupsSetup, capture, devicesExtra, expressiveHost, richTextFor, onAddProfile, onIdentityClosed, deleting, home, lock, backup, pool, poolScan, alerts, plugins, portability, draftSync, searchStore, safetyCode, invite, incoming, guest, channels, onAllRead, wallpaperKv }: ShellProps) {
  useAlertsRefresh(services, alerts); // renews the Home's registration at start when alerts are on (ADR-0210)
  const inviteScan = useQrScanner(scannerCopy);
  const mine = useMyPhoto(services);
  const [photoProblem, setPhotoProblem] = useState(false);
  const changePhoto = (p: PreparedPhoto | null) => { void mine.change(p).then((ok) => { setPhotoProblem(!ok); }); };
  const { place, raw, go, back } = usePlace();
  const me = useActiveProfile();
  useEffect(() => { setInviterName(me?.label); }, [me?.label]);
  const guestSignIn = home?.more?.setup.cloudflare;
  // "Use my existing OM instead" (ADR-0377 decision 4): for an invited person still on a friend's Beacon, with no other profile here (first run then opens).
  const canUseExisting = guest?.active === true && onIdentityClosed !== undefined && deleting?.othersHere === 0;
  const [usingExisting, setUsingExisting] = useState(false);
  const [moveAsked, setMoveAsked] = useState(false);
  const { profiles, switchTo } = useProfiles();
  // On a phone with more than one identity, your photo opens them, with Settings below (operator, 2026-12-27; ADR-UIUX-0023).
  const [switching, setSwitching] = useState(false);
  const expressive = expressiveHost !== undefined && services.client.expressive?.available() === true
    ? { ...expressiveHost, ...(capture?.files === undefined ? {} : { files: capture.files }), copy: expressiveCopy } : undefined;
  const callLog = useCallLog(draftSync);
  const calls = useCallSurface(services, callDriver, callMedia, callLog.view);
  const groupCall = useGroupCallSurface(services, groupCallDriver, callMedia);
  const notedMissed = callLog.missed;
  const missedNow = calls?.notices;
  useEffect(() => { if (missedNow !== undefined) notedMissed(missedNow); }, [missedNow, notedMissed]);
  // A group call counts from when this device is in it until it leaves.
  const roomLive = groupCall?.liveGroup ?? null;
  const roomView = roomLive === null || groupCall === undefined || groupCall.pending ? undefined : groupCall.view(roomLive);
  const roomCall = roomView?.joined === true ? roomView.callId : null;
  const roomRef = useRef({ live: roomLive, video: false });
  roomRef.current = { live: roomLive, video: groupCall?.video ?? false };
  const { groupJoined, groupLeft } = callLog;
  useEffect(() => {
    const { live, video } = roomRef.current;
    if (roomCall === null || live === null) return;
    groupJoined(roomCall, asConversationId(live), video);
    return () => { groupLeft(roomCall); };
  }, [roomCall, groupJoined, groupLeft]);
  const mode = useLayoutMode();
  // A replacement safety code (ADR-0205) being shown from Settings > Recovery; nothing changes until the person confirms it is saved.
  const [replacingKey, setReplacingKey] = useState<OperationId | null>(null);
  // Showing a new safety code is a ceremony: a reload before it is confirmed saved would lose the only copy, so an update waits.
  useEffect(() => (replacingKey === null ? undefined : addBusyProbe(() => true)), [replacingKey]);
  const [drafts, setDrafts] = useState<ReadonlyMap<ConversationId, string>>(() => new Map());
  // The drafts as they are now, not as of the last draw: a send can be answered after its composer was replaced.
  const draftsNow = useRef(drafts);
  const showDrafts = (next: ReadonlyMap<ConversationId, string>): void => { draftsNow.current = next; setDrafts(next); };
  const writeDraft = (id: ConversationId, next: string, sent?: string): void => {
    if (sent !== undefined && (draftsNow.current.get(id) ?? "") !== sent) return; // newer words are in the box
    showDrafts(new Map(draftsNow.current).set(id, next));
    draftSync?.save(id, next);
  };
  // The person's own agent (ADR-0421): answered while OM is open, within what Core says it was given.
  const loadAgent = draftSync?.loadAgent;
  const saveAgent = draftSync?.saveAgent;
  const agentStore = useMemo(() => (loadAgent === undefined || saveAgent === undefined ? undefined : { load: loadAgent, save: saveAgent }), [loadAgent, saveAgent]);
  const agent = useAgentHost(services, agentStore, {
    of: (id) => draftsNow.current.get(id) ?? "",
    set: (id, text) => { writeDraft(id, text); },
  });
  // Files and voice notes waiting to be sent. Memory only: they survive switching chats but never reach disk, and locking or switching identity drops them.
  const [replies, setReplies] = useState<ReadonlyMap<ConversationId, ReplyTarget>>(() => new Map());
  const endReply = (id: ConversationId): void => { setReplies((m) => { const n = new Map(m); n.delete(id); return n; }); };
  const [staged, setStaged] = useState<ReadonlyMap<ConversationId, readonly StagedItem[]>>(() => new Map());
  // Link previews (ADR-0327): off unless turned on in Settings; the composer then offers a card built from what this device holds.
  const [linkPreviews, setLinkPreviewsState] = useState<boolean>(readLinkPreviews);
  const setLinkPreviews = (on: boolean): void => { writeLinkPreviews(on); setLinkPreviewsState(on); };
  const [autoShowPhotos, setAutoShowPhotosState] = useState<boolean>(readAutoShowPhotos);
  const setAutoShowPhotos = (on: boolean): void => { writeAutoShowPhotos(on); setAutoShowPhotosState(on); };
  // The open chat only: its photos follow the setting (ADR-0473).
  const chatServices = useMemo(() => (autoShowPhotos ? { ...services, autoShowPhotos } : services), [services, autoShowPhotos]);
  const channelsChanged = (): void => { void channels?.prefsChanged().catch(() => undefined); };
  // Scheduled send (ADR-0224): the queue lives on this device only, sealed with the identity's other private state, and is released into the
  // ordinary send path at the time chosen, or at the next opportunity if OM was not open then.
  const [scheduled, setScheduledItems] = useState<readonly ScheduledItem[]>([]);
  useEffect(() => {
    if (draftSync?.loadScheduled === undefined) return undefined;
    let live = true;
    draftSync.loadScheduled().then((saved) => { if (live) setScheduledItems((now) => (now.length === 0 ? saved : [...saved.filter((s) => !now.some((n) => n.id === s.id)), ...now])); }, () => undefined);
    return () => { live = false; };
  }, [draftSync]);
  const keepScheduled = useCallback((next: readonly ScheduledItem[]): void => { setScheduledItems(next); draftSync?.saveScheduled?.(next); }, [draftSync]);
  const scheduledNow = useRef(scheduled);
  scheduledNow.current = scheduled;
  const sender = useScheduledSender({ services, items: draftSync?.saveScheduled === undefined ? [] : scheduled, onItems: keepScheduled, loadFiles: async (item) => (await draftSync?.loadScheduledFiles?.(item.id, item.files?.length ?? 0)) ?? null });
  const scheduleControl = useMemo<ScheduleControl | undefined>(() => draftSync?.saveScheduled === undefined ? undefined : ({
    copy: conversationCopy.schedule, items: scheduled, notices: sender.notices, now: Date.now, dismiss: sender.dismiss,
    add: (conversationId, text, dueAt, extra, files) => {
      const item: ScheduledItem = { id: crypto.randomUUID(), conversationId: conversationId as ConversationId, text, dueAt, createdAt: Date.now(), ...(extra?.replyTo === undefined ? {} : { replyTo: extra.replyTo }), ...(extra?.topicId === undefined ? {} : { topicId: extra.topicId }), ...(extra?.threadRootId === undefined ? {} : { threadRootId: extra.threadRootId }), ...(extra?.mentions === undefined || extra.mentions.length === 0 ? {} : { mentions: extra.mentions }) };
      if (files === undefined || files.length === 0) { keepScheduled([...scheduledNow.current, item]); return undefined; }
      const save = draftSync.saveScheduledFiles;
      if (save === undefined) return Promise.resolve(false);
      // The bytes are kept first: an item is never queued without its files.
      return save(item.id, files.map((f) => f.bytes)).then((kept) => { if (kept) keepScheduled([...scheduledNow.current, { ...item, files: files.map(heldFile) }]); return kept; });
    },
    take: async (item) => {
      const files = item.files ?? [];
      const bytes = await draftSync.loadScheduledFiles?.(item.id, files.length);
      return bytes === null || bytes === undefined ? null : files.map((f, n): StagedItem => ({ ...f, id: `held-${item.id}-${String(n)}`, bytes: bytes[n] as Uint8Array }));
    },
    cancel: (id) => { keepScheduled(scheduledNow.current.filter((x) => x.id !== id)); },
  }), [draftSync, scheduled, sender.notices, sender.dismiss, keepScheduled]);
  // Drafts saved on an earlier visit (or before a lock) come back; anything typed since this screen opened wins.
  useEffect(() => {
    if (draftSync === undefined) return;
    let live = true;
    draftSync.load().then((saved) => { if (live && saved.size > 0) showDrafts(new Map([...saved, ...draftsNow.current])); }, () => undefined);
    return () => { live = false; };
  }, [draftSync]);
  const list = useConversationList(services);
  // Kept from the first draw: the sign-in stops being "a return" once its permission is taken, and the part that shows its answer must stay open.
  const [signInReturned] = useState(() => home?.more?.setup.cloudflare?.isReturn() === true || home?.calls?.signIn.isReturn() === true);
  // A friend who joins gets a pop (ADR-UIUX-0028).
  useCelebrateNew(services.ctx.profileId, list.status === "ready" ? list.value.filter((c) => c.relationship === "active").map((c) => c.id) : null);
  const unconnected = list.status === "ready" ? list.value.filter((c) => c.relationship !== "active").length : 0; // people nobody can tell if the profile is closed now
  const { share, clear: clearShare } = useIncomingShare(shareStore);
  const [shared, setShared] = useState<ReadonlyMap<ConversationId, readonly PickedFile[]>>(() => new Map());
  // A share is offered from the chat list: only a chat the person picks after it arrived receives it.
  const offered = useRef<IncomingShare | null>(null);
  const reconnect = useLiveQuery(services, { kind: "GetRelationshipRestore", ctx: services.ctx }, "reconnect");
  const reconnectContacts = reconnect.status === "ready" ? reconnect.value.value : [];
  // A recovery that finished without the Relationship code keeps the contacts sealed until it is typed (ADR-0443).
  const recoveryNow = useLiveQuery(services, { kind: "GetRecoveryStatus", ctx: services.ctx }, "locked-contacts");
  const lockedContacts = recoveryNow.status === "ready" && recoveryNow.value.value.lockedContacts === true;
  // What each row shows beyond name and time: the latest message, and what has arrived since the chat was last shown here.
  const groups = useGroups(services);
  // Invitations held before this device has the group files (D70): listed by a base-module query, never accepted.
  const heldGroups = useHeldGroupInvites(services);
  const groupApi = groupApiOf(services);
  // Communities this person made or is in (ADR-0415), read again when the groups change.
  const communities = useMemo(() => (groups.groups.length === 0 ? [] : communitiesOf(services)), [services, groups.groups]);
  // Join requests this person may answer, across groups; Core lists them only for someone who may.
  const joins = useMemo(() => {
    const waiting = groups.groups.flatMap((g) => {
      try { return (groupApi?.get(services.ctx, g.conversationId)?.joinRequests ?? []).map((r) => ({ chat: g.conversationId as string as ConversationId, group: g.name, invite: r.inviteId, device: r.ownDevice === true })); } catch { return []; }
    });
    const first = waiting[0];
    return first === undefined ? null : { chat: first.chat, group: first.group, count: waiting.length, devices: waiting.every((w) => w.device), occurrence: waiting.map((w) => w.invite).sort().join() };
  }, [groupApi, groups.groups, services.ctx]);
  // The Beacon card an alert's button led to (ADR-0359): there at once, and for the update its sign-in opens without a second press.
  const [cardAsked, setCardAsked] = useState<"update" | "update-start" | "repair" | null>(null);
  const updateTaken = useCallback((): void => { setCardAsked((c) => (c === "update-start" ? "update" : c)); }, []);
  const [pageAsked, setPageAsked] = useState<{ readonly chat: ConversationId; readonly n: number } | null>(null);
  // What the group carriage reports in the background (held, undeliverable, blocked), shown as honest states; a driver-less build reports nothing.
  const groupEvents = useGroupEvents(services, () => { groups.refresh(); });
  const oneToOneIds = useMemo(() => (list.status === "ready" ? list.value.map((c) => c.id) : []), [list]);
  const chatDigests = useConversationDigests(services, oneToOneIds);
  const [topicStored, setTopicStored] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    setTopicStored(null);
    if (draftSync?.loadTopicAttention === undefined) return;
    let live = true;
    draftSync.loadTopicAttention().then((saved) => { if (live) setTopicStored(saved); }, () => { if (live) setTopicStored(new Set()); });
    return () => { live = false; };
  }, [draftSync]);
  const topicAsked = useMemo(() => readAttention(topicStored ?? new Set()), [topicStored]);
  const saveTopicAttention = draftSync?.saveTopicAttention;
  const attentionFor = (id: ConversationId): TopicAttentionControl | undefined => saveTopicAttention === undefined || topicStored === null ? undefined : {
    get: (topic) => topicAsked.get(id)?.get(topic) ?? null,
    set: (topic, value) => {
      saveTopicAttention(id, topic, value);
      const prefix = attentionPrefix(id, topic);
      setTopicStored((prev) => {
        const next = new Set([...(prev ?? [])].filter((x) => !x.startsWith(prefix)));
        if (value !== null) next.add(`${prefix}${value}`);
        return next;
      });
    },
  };
  // Groups sit in the same list as chats (they are conversations with more people). Their rows are read from the group views, newest first.
  const groupRows = useMemo(() => {
    const rows: ConversationSummary[] = [];
    const digs = new Map<ConversationId, ReturnType<typeof digestOfGroup>>();
    const marks = new Map<ConversationId, string>();
    const mentions = new Map<ConversationId, readonly number[]>();
    const followed = new Map<ConversationId, readonly number[]>();
    const tags = new Map<ConversationId, string>();
    if (groupApi === null) return { rows, digs, marks, tags, mentions, followed };
    for (const g of groups.groups) {
      const id = asConversationId(g.conversationId);
      let messages: ReturnType<typeof groupApi.messages> = [];
      try {
        messages = groupApi.messages(services.ctx, g.conversationId);
        mentions.set(id, mentionTimes(groupApi.get(services.ctx, g.conversationId), messages));
      } catch { /* stale context */ }
      // A muted topic is not new here unless it names you; a followed one is told apart (ADR-0434).
      const heard = heardTimes(messages, topicAsked.get(id), mentions.get(id) ?? []);
      const d = { ...digestOfGroup(messages), incomingAt: heard.counted };
      if (heard.followed.length > 0) followed.set(id, heard.followed);
      digs.set(id, d);
      let botChat = false;
      try { botChat = isBotChat(services, groupApi.get(services.ctx, g.conversationId)); } catch { /* stale context */ }
      // A chat with one bot is listed as that bot, marked in words (ADR-0468).
      // It is still a group: `marks` says which rows are, and everything that opens or counts a group reads it.
      marks.set(id, groupsCopy.list.mark(g.members));
      if (botChat) tags.set(id, groupsCopy.scope.bot.mark);
      let addedAt: number | undefined;
      if (d.lastSentAt === null) try { addedAt = groupAddedAt(g.conversationId, groups.invites, groupApi.recentChanges?.(services.ctx, g.conversationId) ?? groupApi.notices(services.ctx, g.conversationId)); } catch { /* stale context */ }
      rows.push({ id, ...(g.photoTag === undefined ? {} : { photoTag: g.photoTag }), personId: id as unknown as ConversationSummary["personId"], displayName: g.name, lastMessageAt: d.lastSentAt, ...(addedAt === undefined ? {} : { addedAt }), notices: [], relationship: "active" });
    }
    return { rows, digs, marks, tags, mentions, followed };
  }, [groupApi, groups.groups, groups.invites, services.ctx, topicAsked]);
  const digests = useMemo(() => (groupRows.digs.size === 0 ? chatDigests : new Map([...chatDigests, ...groupRows.digs])), [chatDigests, groupRows]);
  const chatRows = useMemo<readonly ConversationSummary[] | null>(() => {
    if (list.status !== "ready") return null;
    if (groupRows.rows.length === 0) return list.value;
    return newestFirst([...list.value, ...groupRows.rows]);
  }, [list, groupRows]);
  // Contacts who show the same name or names that look alike (ADR-0197), compared on the shown names; groups are not people and are left out.
  const contactNames = useMemo(() => contactCollisions(chatRows ?? [], (id) => groupRows.marks.has(id)), [chatRows, groupRows.marks]);
  const requestContacts = useMemo(() => (chatRows ?? []).filter((c) => !groupRows.marks.has(c.id)).map((c) => ({ id: c.id, name: shownName(c) })), [chatRows, groupRows.marks]);
  const chatIds = useMemo(() => (chatRows === null ? [] : chatRows.map((c) => c.id)), [chatRows]);
  const selectedIsGroup = (id: ConversationId | null): boolean => id !== null && groupRows.marks.has(id);
  const [seen, setSeenTimes] = useState<ReadonlyMap<ConversationId, number> | null>(null);
  useEffect(() => {
    if (draftSync?.loadSeen === undefined) return;
    let live = true;
    draftSync.loadSeen().then((saved) => { if (live) setSeenTimes(saved); }, () => { if (live) setSeenTimes(new Map()); });
    return () => { live = false; };
  }, [draftSync]);
  // Mute (ADR-0311 and its Room amendment): device-local, chats and groups. A mute that ends by itself wakes this once, at its end.
  const [mutedUntil, setMutedUntil] = useState<MutedUntil | null>(null);
  const [muteTick, setMuteTick] = useState(0);
  useEffect(() => {
    if (draftSync?.loadMuted === undefined) return;
    let live = true;
    draftSync.loadMuted().then((saved) => { if (live) setMutedUntil(saved); }, () => { if (live) setMutedUntil(new Map()); });
    return () => { live = false; };
  }, [draftSync]);
  // muteTick changes when a mute ends by itself, so the set is counted again then.
  const mutedNow = useMemo(() => (mutedUntil === null ? new Set<ConversationId>() : mutedAt(mutedUntil, Date.now())), [mutedUntil, muteTick]);
  useEffect(() => {
    if (mutedUntil === null) return;
    const end = nextMuteEnd(mutedUntil, Date.now());
    if (end === undefined) return;
    const t = setTimeout(() => { setMuteTick((n) => n + 1); }, Math.min(end - Date.now() + 50, 2_147_000_000));
    return () => { clearTimeout(t); };
  }, [mutedUntil, muteTick]);
  // Which kinds of chat may wake this device (Settings > Notifications > More): a kind that is off is quieted like a mute.
  const [notifyTypes, setNotifyTypesState] = useState<NotifyTypes>(readNotifyTypes);
  const setNotifyTypes = (next: NotifyTypes): void => { writeNotifyTypes(next); setNotifyTypesState(next); };
  const onMutedNow = draftSync?.onMutedNow;
  // The chats that stay quiet when OM is closed: the muted ones, and every chat of a kind turned off under Notifications.
  const quietKey = useMemo(() => {
    const oneToOne = chatIds.filter((id) => !groupRows.marks.has(id));
    const inGroups = chatIds.filter((id) => groupRows.marks.has(id));
    return [...quietSet(mutedNow, oneToOne, inGroups, notifyTypes)].sort().join("\n");
  }, [chatIds, groupRows.marks, mutedNow, notifyTypes]);
  useEffect(() => {
    if (mutedUntil === null) return;
    onMutedNow?.(new Set(quietKey === "" ? [] : quietKey.split("\n").map(asConversationId)));
  }, [quietKey, mutedUntil, onMutedNow]);
  const muteFor = (id: ConversationId): MuteControl | undefined => {
    const save = draftSync?.saveMuted;
    if (save === undefined || mutedUntil === null) return undefined;
    return {
      until: mutedUntil.get(id),
      set: (until) => {
        save(id, until);
        setMutedUntil((prev) => { const next = new Map(prev ?? []); if (until === null) next.delete(id); else next.set(id, until); return next; });
      },
    };
  };
  // Archive (ADR-0316 and its Room amendment): device-local view state, chats and groups. A new message brings a chat back unless it is muted.
  const [archived, setArchived] = useState<ArchivedMarks | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => {
    if (draftSync?.loadArchived === undefined) return;
    let live = true;
    draftSync.loadArchived().then((saved) => { if (live) setArchived(saved); }, () => { if (live) setArchived(new Map()); });
    return () => { live = false; };
  }, [draftSync]);
  const saveArchived = draftSync?.saveArchived;
  const markArchived = useCallback((id: ConversationId, mark: number | null, byItself?: boolean): void => {
    if (byItself === true) saveArchived?.(id, mark, true); else saveArchived?.(id, mark);
    setArchived((prev) => { const next = new Map(prev ?? []); if (mark === null) next.delete(id); else next.set(id, mark); return next; });
  }, [saveArchived]);
  const split = useMemo(() => (chatRows === null ? null : splitArchived(chatRows, archived ?? new Map(), mutedNow)), [chatRows, archived, mutedNow]);
  // A chat a new message brought back loses its mark; a muted archived chat's mark follows its latest message.
  useEffect(() => {
    if (archived === null || chatRows === null || saveArchived === undefined) return;
    for (const [id, mark] of archiveChanges(chatRows, archived, mutedNow)) markArchived(id, mark, true);
  }, [chatRows, archived, mutedNow, saveArchived, markArchived]);
  useEffect(() => { if (showArchived && split !== null && split.archived.length === 0) setShowArchived(false); }, [showArchived, split]);
  const archiveFor = (id: ConversationId): ArchiveControl | undefined => {
    if (saveArchived === undefined || archived === null) return undefined;
    const row = chatRows?.find((c) => c.id === id);
    if (row === undefined) return undefined;
    return { archived: split?.archived.some((c) => c.id === id) === true, set: (on) => { markArchived(id, on ? archiveMark(row) : null); } };
  };
  // Pinned chats and chats marked unread (ADR-0384): device-local view state, like mute and archive.
  const [pinned, setPinnedIds] = useState<ReadonlySet<ConversationId> | null>(null);
  const [markedUnread, setUnreadIds] = useState<ReadonlySet<ConversationId> | null>(null);
  useEffect(() => {
    if (draftSync?.loadPinned === undefined || draftSync.loadUnread === undefined) return;
    let live = true;
    draftSync.loadPinned().then((saved) => { if (live) setPinnedIds(saved); }, () => { if (live) setPinnedIds(new Set()); });
    draftSync.loadUnread().then((saved) => { if (live) setUnreadIds(saved); }, () => { if (live) setUnreadIds(new Set()); });
    return () => { live = false; };
  }, [draftSync]);
  const savePinned = draftSync?.savePinned;
  const saveUnread = draftSync?.saveUnread;
  const withFlag = (prev: ReadonlySet<ConversationId> | null, id: ConversationId, on: boolean): ReadonlySet<ConversationId> => {
    const next = new Set(prev ?? []);
    if (on) next.add(id); else next.delete(id);
    return next;
  };
  const markUnread = useCallback((id: ConversationId, on: boolean): void => {
    saveUnread?.(id, on);
    setUnreadIds((prev) => (prev === null || prev.has(id) === on ? prev : withFlag(prev, id, on)));
  }, [saveUnread]);
  // Folders (ADR-0386): device-local view state. Nothing about them is drawn until there is one.
  const [folders, setFolders] = useState<readonly ChatFolder[] | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  // The open folder sheet: one chat's folders, or (with no chat) all folders.
  const [folderSheet, setFolderSheet] = useState<{ readonly chat: ConversationId | null } | null>(null);
  useEffect(() => {
    setFolders(null); setFolderId(null); setFolderSheet(null);
    if (draftSync?.loadFolders === undefined) return;
    let live = true;
    draftSync.loadFolders().then((saved) => { if (live) setFolders(saved); }, () => { if (live) setFolders([]); });
    return () => { live = false; };
  }, [draftSync]);
  const saveFolders = draftSync?.saveFolders;
  const foldersOn = saveFolders !== undefined && folders !== null;
  const changeFolders = (next: readonly ChatFolder[]): void => { saveFolders?.(next); setFolders(next); };
  const folder = folders?.find((f) => f.id === folderId);
  // Block or unblock from a chat's row (ADR-0319): the sheet closes once the chat reads the other way.
  const [blockAsk, setBlockAsk] = useState<{ readonly id: ConversationId; readonly was: boolean } | null>(null);
  const contactOf = (id: ConversationId) => (list.status === "ready" && !selectedIsGroup(id) ? list.value.find((c) => c.id === id && (c.relationship !== "restored" || c.blocked === true)) : undefined);
  const blockContact = blockAsk === null ? undefined : contactOf(blockAsk.id);
  useEffect(() => { if (blockAsk !== null && blockContact !== undefined && (blockContact.blocked === true) !== blockAsk.was) setBlockAsk(null); }, [blockAsk, blockContact]);
  const organizeFor = (id: ConversationId): OrganizeControl | undefined => {
    if (savePinned === undefined || saveUnread === undefined || pinned === null || markedUnread === null) return undefined;
    return {
      pinned: pinned.has(id),
      setPinned: (on) => { savePinned(id, on); setPinnedIds((prev) => withFlag(prev, id, on)); },
      markedUnread: markedUnread.has(id),
      setMarkedUnread: (on) => { markUnread(id, on); },
      ...((a) => a === undefined ? {} : { archive: a })(archiveFor(id)),
      ...(foldersOn ? { openFolders: () => { setFolderSheet({ chat: id }); } } : {}),
      ...((c) => c === undefined ? {} : { block: { blocked: c.blocked === true, ask: () => { setBlockAsk({ id, was: c.blocked === true }); } } })(contactOf(id)),
    };
  };
  // Notes to self (ADR-0397): kept on this device. `notes` stays null until the sealed list is read, so nothing written over it.
  const [notes, setNotes] = useState<readonly Note[] | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  useEffect(() => {
    setNotes(null); setShowNotes(false);
    if (draftSync?.loadNotes === undefined) return;
    let live = true;
    draftSync.loadNotes().then((saved) => { if (live) setNotes(saved); }, () => undefined);
    return () => { live = false; };
  }, [draftSync]);
  const saveNotes = draftSync?.saveNotes;
  const notesOn = saveNotes !== undefined && notes !== null;
  const keepNotes = (next: readonly Note[]): void => { saveNotes?.(next); setNotes(next); };
  // Starred messages (ADR-0385): pointers kept on this device; the list reads the messages as they are now.
  const [starred, setStarred] = useState<ReadonlySet<string> | null>(null);
  const [showStarred, setShowStarred] = useState(false);
  useEffect(() => {
    setStarred(null); setShowStarred(false);
    if (draftSync?.loadStarred === undefined) return;
    let live = true;
    draftSync.loadStarred().then((saved) => { if (live) setStarred(saved); }, () => { if (live) setStarred(new Set()); });
    return () => { live = false; };
  }, [draftSync]);
  const saveStarred = draftSync?.saveStarred;
  const starsOn = saveStarred !== undefined && starred !== null;
  // Something changed on another of the person's devices (ADR-0429): read the lists again in place, without closing what is open.
  useEffect(() => draftSync?.onRemote?.((remote) => {
    const again = <T,>(read: (() => Promise<T>) | undefined, show: (value: T) => void): void => { read?.().then(show, () => undefined); };
    again(draftSync.loadMuted, setMutedUntil);
    again(draftSync.loadArchived, setArchived);
    again(draftSync.loadPinned, setPinnedIds);
    again(draftSync.loadStarred, setStarred);
    again(draftSync.loadTopicAttention, setTopicStored);
    again(draftSync.loadFolders, setFolders);
    if (remote.size > 0) showDrafts(new Map([...draftsNow.current, ...remote]));
  }), [draftSync]);
  const setStar = (key: string, on: boolean): void => {
    saveStarred?.(key, on);
    setStarred((prev) => { const next = new Set(prev ?? []); if (on) next.add(key); else next.delete(key); return next; });
  };
  const starsFor = (id: ConversationId): StarControl | undefined => !starsOn ? undefined : {
    has: (message) => starred.has(starKey(id, message)),
    set: (message, on) => { setStar(starKey(id, message), on); },
  };
  const chatName = (id: ConversationId): string => {
    const row = [...(chatRows ?? []), ...channelSurface.rows].find((c) => c.id === id);
    return row === undefined ? "" : shownName(row);
  };
  const chatsBeforeAccept = useRef<readonly string[]>([]);
  // A search hit names a message too; it is kept in memory only (never in the address) and dropped when the chat changes.
  const [hitFocus, setHitFocus] = useState<{ readonly chat: string; readonly messageId: MessageId; readonly ctx: unknown } | null>(null);
  const selected = place.kind === "chats" ? (place.chat as ConversationId | null) : null;
  const wall = useWallpapers(wallpaperKv, selected);
  const wallpaperFor = (id: ConversationId) => (wallpaperKv === undefined ? undefined : {
    value: wall.own,
    set: (next: Parameters<typeof wall.setChat>[1]) => { wall.setChat(id, next); },
    usePhoto: (file: Blob) => wall.usePhotoFor(id, file),
    openAll: () => { openSettings("appearance", "display", "appearance.wallpaper"); },
  });
  // The sound for a new message (ADR-0398): the quiet chats above stay silent here too.
  const quietNow = useMemo(() => (mutedUntil === null ? null : new Set(quietKey === "" ? [] : quietKey.split("\n").map(asConversationId))), [mutedUntil, quietKey]);
  // A followed topic is heard through its group's mute (ADR-0434), unless group alerts are off altogether.
  const loud = useMemo(() => followedThroughMute(digests, quietNow, groupRows.followed, notifyTypes.rooms ? mutedNow : new Set<ConversationId>()), [digests, quietNow, groupRows.followed, mutedNow, notifyTypes.rooms]);
  const sound = useMessageSound({ digests: loud.digests, quiet: loud.quiet, openChat: selected, alerts });
  const peerAccount = selected !== null && list.status === "ready" ? list.value.find((x) => x.id === selected)?.peerAccount : undefined;
  // A chat with a disappearing timer sends no previews (ADR-0320 section 4); Core refuses one there too.
  const disappearing = selected !== null && list.status === "ready" && (list.value.find((x) => x.id === selected)?.disappearAfterS ?? 0) > 0;
  // ADR-0357: after a guest's first sent message, one gentle card offers a photo; Not now keeps it away for a week.
  const [photoCardTick, setPhotoCardTick] = useState(0);
  const showPhotoCard = useMemo(
    () => photoCardDue(services.ctx.profileId, { guest: guest !== undefined, hasPhoto: mine.photo !== undefined, sentNow: [...digests.values()].some((d) => d.lastFromMe), now: Date.now() }),
    // photoCardTick is read so the card is checked again after Not now.
    [services.ctx.profileId, guest, mine.photo, digests, photoCardTick],
  );
  const peerName = selected !== null && list.status === "ready" ? (() => { const c = list.value.find((x) => x.id === selected); return c === undefined ? undefined : shownName(c); })() : undefined;
  useEffect(() => { if (hitFocus !== null && hitFocus.chat !== selected) setHitFocus(null); }, [hitFocus, selected]);
  // Opening a chat clears its unread mark. Marking the chat that is already open keeps the mark until it is opened again.
  const unreadLoaded = markedUnread !== null;
  useEffect(() => { if (selected !== null && unreadLoaded) markUnread(selected, false); }, [selected, unreadLoaded, markUnread]);
  const settings: SettingsPage | null = place.kind === "settings" ? place.page : null;
  const display = useDisplay();
  const savingCode = place.kind === "safety-code" && safetyCode !== undefined;
  const requests = useRequests(services);
  const seenMarks = useLiveQuery(services, { kind: "GetSeenMarks", ctx: services.ctx }, "seen-marks");
  const seenElsewhere = seenMarks.status === "ready" ? seenMarks.value.value.marks : undefined;
  const [alertShowing, setAlertShowing] = useState(false);
  const away = useWindowHidden();
  // The open chat is shown, so it is seen, but only while the window is: what comes to a hidden OM is still unread the next time
  // it is opened, even if the system closed it in between. A chat met for the first time
  // starts as seen when you have written in it (its history is not "new"). When you have not, somebody wrote first while OM was
  // closed, such as a friend who joined with your link, and that is unread.
  // What stands above your own reply was read, on whichever of your devices you wrote it (ADR-0408), and so is what you
  // looked at on another of them (ADR-0409).
  useEffect(() => {
    if (seen === null || draftSync?.saveSeen === undefined) return;
    const next = new Map(seen);
    let readElsewhere = false;
    for (const id of chatIds) {
      const d = digests.get(id);
      if (d === undefined) continue;
      const before = next.get(id);
      const latest = d.lastSentAt ?? 0;
      const read = Math.max(d.answeredUpTo ?? 0, seenElsewhere?.[id] ?? 0);
      const mark = id === selected && !away ? latest : before ?? (d.lastFromMe || d.answeredUpTo !== undefined ? latest : read);
      if (before === undefined || before < mark) { next.set(id, mark); draftSync.saveSeen(id, mark); }
      if (before === undefined || !d.incomingAt.some((at) => at > before && at <= read)) continue;
      readElsewhere = true;
      if ((next.get(id) ?? before) < read) { next.set(id, read); draftSync.saveSeen(id, read); }
    }
    if (next.size !== seen.size || [...next].some(([id, at]) => seen.get(id) !== at)) setSeenTimes(next);
    // Nothing is left to read anywhere, so this device's "New message" notice has nothing to say.
    const allRead = (): boolean => chatIds.every((id) => { const d = digests.get(id); const mark = next.get(id); return d !== undefined && mark !== undefined && d.incomingAt.every((at) => at <= mark); });
    if (readElsewhere && requests.invited.length + requests.others.length === 0 && allRead()) onAllRead?.();
  }, [seen, digests, chatIds, selected, away, draftSync, seenElsewhere, requests.invited.length, requests.others.length, onAllRead]);
  useReadReceipts(services, selected, selected === null ? undefined : digests.get(selected)?.incomingAt);
  useEffect(() => {
    if (guest === undefined || guest.replied) return;
    let first: number | undefined;
    for (const d of digests.values()) for (const at of d.incomingAt) first = first === undefined ? at : Math.min(first, at);
    if (first !== undefined) guest.onReply(first);
  }, [digests, guest]);
  const unread = useMemo(() => {
    const out = new Map<ConversationId, number>();
    if (seen === null) return out;
    for (const [id, d] of digests) {
      const mark = seen.get(id);
      if (mark === undefined || id === selected) continue;
      const n = d.incomingAt.filter((at) => at > mark).length;
      if (n > 0) out.set(id, n);
    }
    return out;
  }, [seen, digests, selected]);
  const mentioned = useMemo(() => mentionedChats(groupRows.mentions, seen, selected), [groupRows, seen, selected]);
  const select = (id: ConversationId): void => { markUnread(id, false); go({ kind: "chats", chat: id }); };
  const statusArea = useStatusArea(services, list.status === "ready" ? list.value : [], conversationCopy.status, {
    open: place.kind === "status", onOpen: () => { go({ kind: "status" }); }, onClose: () => { back(CHATS); }, onLeave: () => { go(CHATS, { replace: true }); }, openChat: select,
  });
  const toChats = (): void => { back(CHATS); };

  // Omnibar (find or do) and the new-conversation sheet. Both are local: nothing typed in the Omnibar leaves this device.
  const [omniOpen, setOmniOpen] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  // What was typed and picked there stays while the sheet is open, even if it is drawn again; closing or creating empties it.
  const newGroupDraft = useRef<NewGroupDraft | null>(null);
  const closeNewGroup = (): void => { newGroupDraft.current = null; setNewGroupOpen(false); };
  const [groupsGateOpen, setGroupsGateOpen] = useState<"new_group" | "invitation" | "rejoin" | "bot_chat" | null>(null);
  // Groups are offered when this device has them, or can get them on first use. Without the module the first tap fetches it; with it, it opens the sheet.
  // A signed release offers no way into Rooms until they are released (ADR-0301); the groups below are then never shown.
  const groupsOffered = ROOMS_OFFERED && (groups.available || groupsSetup !== undefined);
  // Once the groups are ready the held invitations become ordinary pending ones: the loader has done its job.
  useEffect(() => { if (groups.available) setGroupsGateOpen(null); }, [groups.available]);
  const startNewGroup = (): void => { if (groups.available) setNewGroupOpen(true); else setGroupsGateOpen("new_group"); };
  // The app restarts onto the groups module after its first load: take the person back to the sheet they asked for.
  useEffect(() => { if (groups.available && takeOpenNewGroup()) setNewGroupOpen(true); }, [groups.available]);
  const [groupTick, setGroupTick] = useState(0);
  const [newChat, setNewChat] = useState<{ readonly focus: "share" | "scan" | "qr"; readonly link: string | undefined } | null>(null);
  // Whether "New channel" is offered is asked again each time it could be shown: the person may have set up their Beacon meanwhile.
  useEffect(() => { channelSurface.check(); }, [channels, newChat, omniOpen]);
  const [acceptedAfter, setAcceptedAfter] = useState<readonly string[] | null>(null);
  const chatIdsNow = useRef<readonly string[]>([]);
  chatIdsNow.current = list.status === "ready" ? list.value.map((c) => c.id) : [];
  const chatIdsAtOpen = useRef<readonly string[]>([]);
  const openNew = useCallback((focus: "share" | "scan" | "qr", link?: string): void => {
    chatIdsAtOpen.current = chatIdsNow.current;
    setOmniOpen(false);
    setNewChat({ focus, link });
  }, []);
  // "Show my QR" has a screen of its own. Whoever joins while it is open (scanned in person) opens as a chat.
  const [qrSeed, setQrSeed] = useState<InviteSeed | null>(null);
  const openQr = useCallback((seed: InviteSeed | null = null): void => {
    setQrSeed(seed);
    setOmniOpen(false);
    setNewChat(null);
    setAcceptedAfter(chatIdsNow.current);
    go({ kind: "qr" });
  }, [go]);
  const onQr = place.kind === "qr";
  const wasOnQr = useRef(onQr);
  useEffect(() => {
    if (wasOnQr.current && !onQr) setAcceptedAfter(null);
    wasOnQr.current = onQr;
  }, [onQr]);
  // Cmd/Ctrl+K opens the same Omnibar as the visible control (and closes it again).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (newChat === null) setOmniOpen((open) => !open);
    };
    globalThis.addEventListener("keydown", onKey);
    return () => { globalThis.removeEventListener("keydown", onKey); };
  }, [newChat]);
  // Alt+Up and Alt+Down open the chat above or below in the list, as chat apps do (ADR-UIUX-0026). In a field with words the keys
  // stay the system's own (OMNIBAR_VOICE_AND_KEYBOARD.md), and nothing moves under an open sheet.
  const switchChat = useRef<(by: 1 | -1) => boolean>(() => false);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      const at = e.target;
      if ((at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement) && at.value !== "") return;
      if (document.querySelector("[role=dialog]") !== null) return;
      if (switchChat.current(e.key === "ArrowDown" ? 1 : -1)) e.preventDefault();
    };
    globalThis.addEventListener("keydown", onKey);
    return () => { globalThis.removeEventListener("keydown", onKey); };
  }, []);
  // A chat added from the sheet opens, like one added from an invitation link.
  useEffect(() => {
    if (acceptedAfter === null || list.status !== "ready") return;
    const fresh = list.value.find((c) => !acceptedAfter.includes(c.id));
    if (fresh === undefined) return;
    go({ kind: "chats", chat: fresh.id });
    setAcceptedAfter(null);
  }, [acceptedAfter, list, go]);

  // An accepted invite adds its chat at once (it says it is waiting for the other person): open it so the person sees what happened.
  const newChatAfter = incoming?.newChatAfter ?? null;
  const newChatOpened = incoming?.onNewChatOpened;
  useEffect(() => {
    if (newChatAfter === null || list.status !== "ready") return;
    const fresh = list.value.find((c) => !newChatAfter.includes(c.id));
    if (fresh === undefined) return;
    go({ kind: "chats", chat: fresh.id });
    newChatOpened?.();
  }, [newChatAfter, list, newChatOpened, go]);

  const shareSheet = invite?.platform.share();
  const channelLink = usePendingChannel();
  const channelGroups = ROOMS_OFFERED && groups.available
    ? { list: groups.groups.map((g) => ({ id: g.conversationId, name: g.name })), open: (id: string) => { select(asConversationId(id)); } }
    : undefined;
  const channelSurface = useChannelSurface({
    store: channels, selected, groups: channelGroups,
    sharing: { renderQr: invite?.renderQr ?? (() => null), copyText: (text) => copyText(text), ...(shareSheet === undefined || shareSheet.state === "unavailable" ? {} : { share: (content) => shareSheet.api.share(content) }) },
    onSelect: (id) => { select(id); }, onBack: () => { toChats(); }, pendingLink: channelLink, onPendingTaken: takeChannelLink,
  });
  useSyncExternalStore(watchGroupPasses, groupPassesVersion); // a shared group link is drawn again when its guest places are ready
  // A group link opened in this tab, pasted or scanned (ADR-0373): the sheet reads it here and sends nothing until "Ask to join".
  const groupLink = usePendingGroupLink();
  const openGroupLink = useCallback((text: string): boolean => {
    const link = ROOMS_OFFERED ? parseGroupLink(text) : null;
    if (link === null) return false;
    setNewChat(null);
    setPendingGroupLink(link);
    return true;
  }, []);
  const closeGroupLink = (): void => { setPendingGroupLink(null); };
  // A chat with a bot (ADR-0468): the link waits in this sheet; nothing is fetched or made until the person presses.
  const [botChatAsked, setBotChatAsked] = useState<{ readonly link: string } | null>(null);
  const startBotChat = useCallback((link: string): void => {
    setNewChat(null);
    if (groups.available) setBotChatAsked({ link }); else setGroupsGateOpen("bot_chat");
  }, [groups.available]);
  const channelOpen = channelOfRow(selected) !== null;
  // Files dragged onto the window go to the open chat's tray (never sent until Send); a channel or a chat with no box takes none.
  const dropInto = selected === null || channelOpen ? null : selected;
  const restored = list.status === "ready" && list.value.some((c) => c.id === dropInto && c.relationship === "restored");
  useFileDrop(dropInto === null || restored || guest?.stage === "send_waits" ? undefined : (files) => { setShared((m) => new Map(m).set(dropInto, files)); });
  // An address that names nothing real (a chat that is not here, a step this host does not have) falls back to the root, not to an error.
  const relinked = selected === null ? undefined : chatRows?.find((c) => c.relinkedFrom === selected);
  useEffect(() => {
    if (relinked !== undefined) go({ kind: "chats", chat: relinked.id }, { replace: true });
  }, [relinked, go]);
  const chatGone = channelOpen
    ? channels === undefined || (channelSurface.ready && !channelSurface.rows.some((c) => c.id === selected))
    : selected !== null && newChatAfter === null && relinked === undefined && chatRows !== null && !chatRows.some((c) => c.id === selected);
  /** Copies a public line (the setup value for a backup delivery service) through the Action Registry like every platform capability. */
  const copyText = async (text: string): Promise<boolean> => {
    if (invite === undefined) return false;
    const clipboard = invite.platform.clipboard();
    const r = services.registry.resolve({ actionId: "copy-text", params: { sensitive: false }, ctx: services.ctx, origin: "direct" });
    if (clipboard.state === "unavailable" || r.status !== "platform" || r.request.capability !== "Clipboard") return false;
    return (await clipboard.api.write(text, { sensitive: false })) === "written";
  };
  /**
   * Copies a secret the person asked to copy (the archive recovery key, ADR-0333 amendment), as RecoveryKeyStep does: marked
   * sensitive where the platform can; where it cannot (the web) it still copies, and the screen says other apps may read it.
   */
  const copySecret = async (text: string): Promise<SecretCopyResult> => {
    if (invite === undefined) return "failed";
    const clipboard = invite.platform.clipboard();
    const sensitive = invite.platform.capabilities().families.clipboard.detail !== "sensitive_unsupported";
    const r = services.registry.resolve({ actionId: "copy-text", params: { sensitive }, ctx: services.ctx, origin: "direct" });
    if (clipboard.state === "unavailable" || r.status !== "platform" || r.request.capability !== "Clipboard" || r.request.sensitive !== sensitive) return "failed";
    try {
      return (await clipboard.api.write(text, { sensitive })) === "written" ? (sensitive ? "copied" : "copied_open") : "failed";
    } catch {
      return "failed";
    }
  };
  const canCopySecret = invite !== undefined && invite.platform.clipboard().state !== "unavailable";
  // Copying a message's text from its touch menu (ADR-UIUX-0021): private content, so the same path as a secret.
  const copyMessage = canCopySecret ? async (text: string): Promise<boolean> => (await copySecret(text)) !== "failed" : undefined;
  const installState = useInstall();
  // Counts what was done to the Beacon here, so its state line is asked again.
  const [beaconProbe, setBeaconProbe] = useState(0);
  const beaconChanged = (): void => { setBeaconProbe((n) => n + 1); };
  // Which parts of Settings this host can show (ADR-UIUX-0019): a page with none of its sections is not offered.
  const sectionOn: Readonly<Record<SettingsSection, boolean>> = {
    // The photo is set on the profile card itself (ADR-0357), so its section never renders as a block of its own.
    photo: false,
    addProfile: onAddProfile !== undefined, delete: onIdentityClosed !== undefined, alerts: alerts !== undefined, lock: lock !== undefined,
    protection: true, recovery: true, backup: backup !== undefined, history: portability !== undefined, devices: true, display: display !== undefined,
    delivery: home !== undefined, help: true, plugins: plugins !== undefined, diagnostics: true, rawEditor: true,
    about: true, madeOf: true, support: true, beaconSees: home !== undefined, storageUsed: true, pool: pool !== undefined, agent: agentStore !== undefined, bots: roomScopeApiOf(services) !== null,
  };
  // A registered setting is offered when its section is, and (for these) when the host supplies what it needs.
  const keyNeeds: Readonly<Partial<Record<SettingKey, boolean>>> = {
    "beacon.guests": home?.guests !== undefined, "beacon.freeUse": home?.freeUse !== undefined, "beacon.update": home?.update !== undefined, "beacon.repair": home?.repair !== undefined, "beacon.calls": home?.calls !== undefined, "beacon.files": home?.storage !== undefined, "beacon.extras": home?.beacons !== undefined, "beacon.moreServices": home?.more !== undefined, "privacy.safetyCode": safetyCode !== undefined,
    "devices.useExisting": canUseExisting,
    // Install OM shows only while OM is not installed and this browser can install it (or, on iOS, be told how).
    "help.install": installState.kind === "promptable" || installState.kind === "ios-manual",

    // Kinds of chat can be quieted only where muting reaches the Beacon; group chats only where groups are offered.
    "notifications.chats": draftSync?.onMutedNow !== undefined, "notifications.rooms": draftSync?.onMutedNow !== undefined && groupsOffered,
    "notifications.followedChannels": channels !== undefined, "notifications.ownChannels": channels !== undefined, "privacy.channelName": channels !== undefined,
  };
  const keyOn = (key: SettingKey): boolean => {
    const e = settingEntry(key);
    return e !== undefined && sectionOn[e.section] && keyNeeds[key] !== false;
  };
  const pageOn = (page: SettingsPageId): boolean => page === "profile" || sectionsOf(page).some((s) => sectionOn[s]);
  // A page's Tier 2 settings are on its second screen (ADR-UIUX-0024): whether this key, or this section alone, is there.
  const onSecondScreen = (section: SettingsSection | undefined, key: SettingKey | undefined): boolean => {
    if (key !== undefined) { const e = settingEntry(key); return e !== undefined && passOfTier(e.tier) === "more"; }
    if (section === undefined) return false;
    const passes = SETTINGS_REGISTRY.filter((e) => e.section === section && keyOn(e.key)).map((e) => passOfTier(e.tier));
    return passes.includes("more") && !passes.includes("top");
  };
  const hasSecondScreen = (page: SettingsPageId): boolean => sectionsOf(page).some((s) => sectionOn[s] && SETTINGS_REGISTRY.some((e) => e.section === s && keyOn(e.key) && passOfTier(e.tier) === "more"));
  const noSuchPlace = (place.kind === "safety-code" && safetyCode === undefined) || (place.kind === "settings" && place.page !== "menu" && !pageOn(place.page)) || (place.kind === "qr" && invite === undefined) || (place.kind === "calls" && calls === undefined) || chatGone;
  // A second screen with nothing on it is its page; an old address whose section moved to the second screen goes there.
  const moved: Place | null = place.kind !== "settings" || place.page === "menu" ? null
    : place.more === true ? (hasSecondScreen(place.page) ? null : { kind: "settings", page: place.page })
    : place.section !== undefined && onSecondScreen(place.section, undefined) ? { kind: "settings", page: place.page, more: true } : null;
  // An old Settings address, or an Omnibar result that names an old page or one setting, opens the new page there; a setting in
  // the page's "More" fold opens the fold.
  const sectionToShow = useRef<{ readonly section?: SettingsSection; readonly key?: SettingKey } | undefined>(undefined);
  if (place.kind === "settings" && place.section !== undefined) sectionToShow.current = { section: place.section };
  const openSettings = useCallback((page: SettingsPage, section?: SettingsSection, key?: SettingKey): void => {
    sectionToShow.current = section === undefined && key === undefined ? undefined : { ...(section === undefined ? {} : { section }), ...(key === undefined ? {} : { key }) };
    go(page !== "menu" && onSecondScreen(section, key) ? { kind: "settings", page, more: true } : { kind: "settings", page });
    // `onSecondScreen` reads only what is offered now; the callback stays stable for the Omnibar's list.
  }, [go]);
  const onUseExisting = canUseExisting ? (): void => { setUsingExisting(true); openSettings("devices", "devices", "devices.useExisting"); } : undefined;
  useEffect(() => {
    const target = sectionToShow.current;
    if (settings === null) { setMoveAsked(false); setCardAsked(null); }
    if (target === undefined || settings === null) return;
    const el = (target.key === undefined ? null : document.querySelector(`[data-settings-pass] [data-setting=${JSON.stringify(target.key)}]`))
      ?? (target.section === undefined ? null : document.querySelector(`[data-settings-section="${target.section}"]`));
    if (el === null) return;
    sectionToShow.current = undefined;
    const fold = el.closest("details");
    if (fold !== null) fold.open = true;
    // A page is read from its top. Only something further down than the middle of the screen is scrolled to.
    const pane = el.closest(".om-shell__detail");
    if (pane !== null) {
      const view = pane.getBoundingClientRect();
      if (el.getBoundingClientRect().top - view.top <= view.height / 2) return;
    }
    (el as Partial<Element>).scrollIntoView?.({ block: "start" }); // jsdom has none
  });
  // The pane is the same element from one page to the next on a wider screen, so each page starts at its own top. Before the
  // effect above (a layout effect), which then moves to the thing asked for.
  useLayoutEffect(() => {
    const pane = settings === null ? null : document.querySelector(".om-shell__detail");
    if (pane !== null) pane.scrollTop = 0;
  }, [settings]);
  useEffect(() => { if (noSuchPlace) go(CHATS, { replace: true }); }, [noSuchPlace, go]);
  // The address bar shows the place's own address ("/index.html" and "/nope" become "/"), so what is shown can be copied and reopened.
  useEffect(() => { if (!noSuchPlace && placeUrl(moved ?? place) !== raw) go(moved ?? place, { replace: true }); }, [raw, place, moved, noSuchPlace, go]);

  // The installed app's "New chat" shortcut (the manifest) opens the same sheet as the button; the query is read before the address is tidied.
  const [newChatAsked] = useState(() => globalThis.location.search === "?new=chat");
  const shortcutDone = useRef(false);
  useEffect(() => {
    if (!newChatAsked || shortcutDone.current || invite === undefined) return;
    shortcutDone.current = true;
    try { globalThis.history.replaceState(globalThis.history.state, "", globalThis.location.pathname + globalThis.location.hash); } catch { /* the query stays */ }
    openNew("share");
  }, [newChatAsked, invite, openNew]);

  // Each place has its own tab title (never a chat name), and a change of place moves focus to the page, not to a control that left.
  const placeKey = JSON.stringify(place);
  const first = useRef(true);
  const loudUnread = useMemo(() => {
    if (loud.heard.size === 0) return unread;
    const out = new Map(unread);
    for (const [id, at] of loud.heard) {
      const mark = seen?.get(id);
      out.set(id, mark === undefined || id === selected ? 0 : at.filter((t) => t > mark).length);
    }
    return out;
  }, [unread, loud.heard, seen, selected]);
  const unreadCount = useUnreadCount(loudUnread, loud.quiet, selected, loud.digests);
  useAppBadge(unreadCount);
  useEffect(() => {
    document.title = titleWithCount(placeTitle(place, { app: t.appName, chats: t.chats, settings: t.settingsHeading, safetyCode: t.safetyCode.action, ...t.tabs }), unreadCount);
  }, [placeKey, unreadCount]);
  useEffect(() => {
    // The diagnostic log keeps which part of the app opened, never which chat.
    diagLog.add("open", { place: place.kind === "settings" ? `settings/${place.page}` : place.kind === "chats" ? (place.chat === null ? "chats" : "chat") : place.kind });
    if (first.current) { first.current = false; return; }
    document.getElementById("om-main")?.focus({ preventScroll: true });
  }, [placeKey]);

  // The person, not the word "Settings": their name and initial open Settings. A dot says something there needs them (the safety code).
  const name = me?.label ?? t.settings;
  // The OM address on the profile card (ADR-0290): the first published one, if any.
  const addresses = useLiveQuery(services, { kind: "GetAddresses", ctx: services.ctx }, "settings-addresses");
  const myAddress = addresses.status === "ready" ? addresses.value.value[0]?.address : undefined;
  const attention = safetyCode !== undefined;
  // Chats is a place, not "back": going there must not walk the history through the settings pages that were open.
  const toChatsRoot = (): void => { go(CHATS, { motion: "back" }); };
  useEffect(() => { if (share !== null) go(CHATS); }, [share, go]);
  useEffect(() => {
    if (share === null) return;
    if (selected === null) { offered.current = share; return; }
    if (offered.current !== share || selectedIsGroup(selected) || list.status !== "ready" || !list.value.some((c) => c.id === selected && c.relationship !== "restored")) return;
    if (share.text !== "") {
      const before = drafts.get(selected) ?? "";
      const next = before === "" ? share.text : `${before}\n${share.text}`;
      writeDraft(selected, next);
    }
    if (share.files.length > 0) setShared((m) => new Map(m).set(selected, share.files));
    clearShare();
  }, [share, selected, list]);
  // Who you are, as your photo alone, where other messengers keep it: at the top of the chat list (operator, 2026-12-27;
  // ADR-UIUX-0023). With more than one identity, a phone's photo opens them. On wide screens both stay in the top bar.
  const manyHere = mode === "compact" && profiles.length > 1;
  const meControl = (
    <Button
      variant="quiet" className="om-me" aria-pressed={settings !== null} data-many={manyHere || undefined} aria-haspopup={manyHere ? "dialog" : undefined}
      aria-label={`${name}, ${t.settings}${attention ? `, ${t.settingsNeedsAttention}` : ""}`}
      onClick={() => { if (manyHere) setSwitching(true); else if (settings === null) go({ kind: "settings", page: "menu" }); else toChatsRoot(); }}
    >
      <span className="om-me__avatar"><Avatar name={name} photo={mine.photo} /></span>
    </Button>
  );
  const profileControl = mode === "compact" ? undefined : (
    <>
      <ConnectedProfileSwitcher labels={switcherLabels} />
      {meControl}
    </>
  );
  const switchSheet = switching ? (
    <Sheet title={t.switchProfile.title} closeLabel={t.switchProfile.close} onClose={() => { setSwitching(false); }}>
      <div className="om-switch">
        <ProfileSwitcher profiles={profiles} activeProfileId={me?.id ?? null} labels={switcherLabels} onSwitch={(id) => { setSwitching(false); switchTo(id); }} />
        <Button variant="quiet" onClick={() => { setSwitching(false); go({ kind: "settings", page: "menu" }); }}><Icon name="settings" size={20} />{t.settings}</Button>
      </div>
    </Sheet>
  ) : null;
  // The optional tabs (RECONCILED_INTERACTION_MODEL §2): Chats only until the person adds some. What a tab opens is reached
  // from the Omnibar and its address whether it is shown or not.
  const tabs = (display?.value.tabs ?? []).filter((tab) => tab !== "calls" || calls !== undefined);
  const destination = place.kind === "calls" || place.kind === "people" || place.kind === "files" ? place.kind : null;
  // Back from a tab goes to Chats: the first tab opened from there is a step, moving between tabs is not.
  const tabFromChats = useRef(false);
  const openDestination = (id: string): void => {
    if (id === "calls" || id === "people" || id === "files") {
      const fromChats = place.kind === "chats" && place.chat === null;
      if (place.kind !== id) {
        if (fromChats) tabFromChats.current = true;
        go({ kind: id }, destination === null ? {} : { replace: true });
      }
    } else if (destination !== null) {
      if (tabFromChats.current) back(CHATS); else go(CHATS, { replace: true });
    } else if (place.kind !== "chats" || place.chat !== null) toChatsRoot();
  };
  useEffect(() => { if (place.kind === "chats") tabFromChats.current = false; }, [place.kind]);
  const shortcut = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform) ? "\u2318K" : "Ctrl K";
  const omniEntries = useMemo<readonly OmniEntry[]>(() => {
    const out: OmniEntry[] = [];
    chatRows?.forEach((c, i) => {
      const n = contactNames.of(c.id);
      const name = shownName(c);
      out.push({
        id: `chat-${c.id}`, kind: "conversation", label: n === null ? name : groupsCopy.sameName.of(name, n.index, n.of),
        ...(n === null ? {} : { cue: t.omniNameCue[n.kind] }),
        suggested: i < 3, run: () => { go({ kind: "chats", chat: c.id }); },
      });
    });
    for (const c of channelSurface.rows) out.push({ id: `chat-${c.id}`, kind: "conversation", label: shownName(c), run: () => { go({ kind: "chats", chat: c.id }); } });
    if (channels !== undefined) {
      if (channelSurface.canCreate) out.push({ id: "new-channel", kind: "action", label: channelsCopy.newChannel, keywords: channelsCopy.keywords, run: () => { setOmniOpen(false); go(CHATS); channelSurface.openCreate(); } });
      out.push({ id: "open-channel", kind: "action", label: channelsCopy.openLink, keywords: channelsCopy.keywords, run: () => { setOmniOpen(false); go(CHATS); channelSurface.openLink(); } });
    }
    if (invite !== undefined) {
      out.push({ id: "invite", kind: "action", label: t.omniActions.invite, keywords: t.omniKeywords.invite, suggested: true, run: () => { openNew("share"); } });
      out.push({ id: "scan", kind: "action", label: t.omniActions.scan, keywords: t.omniKeywords.scan, suggested: true, run: () => { openNew("scan"); } });
      out.push({ id: "qr", kind: "action", label: t.omniActions.showQr, keywords: t.omniKeywords.showQr, suggested: true, run: () => { openQr(); } });
    }
    if (groupsOffered) {
      // UI-10: the entry is bound to the profile it was made for; run after a switch and it does nothing.
      const made = services.ctx;
      out.push({ id: "new-group", kind: "action", label: groupsCopy.newGroup.action, keywords: groupsKeywords, run: () => { if (made === services.ctx) { setOmniOpen(false); startNewGroup(); } } });
    }
    if (communities.length > 0) out.push({ id: "communities", kind: "action", label: groupsCopy.community.list, run: () => { setOmniOpen(false); go({ kind: "communities" }); } });
    out.push({ id: "chats", kind: "action", label: t.omniActions.chats, keywords: t.omniKeywords.chats, run: () => { go(CHATS); } });
    if (calls !== undefined) out.push({ id: "calls", kind: "action", label: t.tabs.calls, keywords: t.omniKeywords.calls, run: () => { setOmniOpen(false); go({ kind: "calls" }); } });
    out.push({ id: "people", kind: "action", label: t.tabs.people, keywords: t.omniKeywords.people, run: () => { setOmniOpen(false); go({ kind: "people" }); } });
    out.push({ id: "files", kind: "action", label: t.tabs.files, keywords: t.omniKeywords.files, run: () => { setOmniOpen(false); go({ kind: "files" }); } });
    if (notesOn) out.push({ id: "notes", kind: "action", label: conversationCopy.notes.title, run: () => { setOmniOpen(false); go(CHATS); setShowStarred(false); setShowNotes(true); } });
    if (starsOn) out.push({ id: "starred", kind: "action", label: conversationCopy.star.title, run: () => { setOmniOpen(false); go(CHATS); setShowNotes(false); setShowStarred(true); } });
    if (foldersOn) out.push({ id: "folders", kind: "action", label: conversationCopy.folders.title, run: () => { setOmniOpen(false); go(CHATS); setFolderSheet({ chat: null }); } });
    out.push({ id: "settings", kind: "setting", label: t.omniActions.settings, keywords: t.omniKeywords.settings, run: () => { go({ kind: "settings", page: "menu" }); } });
    // Every page by its new name, and every old page name as its own result that opens the page on that section.
    for (const page of ALL_PAGES) if (pageOn(page)) out.push({ id: `settings-${page}`, kind: "setting", label: t.settingsPages[page].title, keywords: settingsSearchWords(page, sectionOn), run: () => { openSettings(page); } });
    for (const [section, c] of Object.entries(sectionTitles()) as [SettingsSection, { readonly title: string; readonly words: string }][]) {
      const page = sectionsPage(section);
      if (sectionOn[section] && section !== "addProfile" && c.title !== t.settingsPages[page].title) out.push({ id: `settings-section-${section}`, kind: "setting", label: c.title, keywords: `${c.words} ${t.settingsPages[page].title}`, run: () => { openSettings(page, section); } });
    }
    // Each registered setting by its own name ("Text size", "Lock when away"), unless a page or section already has that name.
    const named = new Set(out.map((e) => e.label.toLowerCase()));
    for (const e of SETTINGS_REGISTRY) {
      const label = t.settingsNames[e.key];
      if (!keyOn(e.key) || passOfTier(e.tier) === null || e.key === "privacy.safetyCode" || e.key === "profile.addProfile" || named.has(label.toLowerCase())) continue;
      named.add(label.toLowerCase());
      out.push({ id: `setting-${e.key}`, kind: "setting", label, keywords: `${t.settingsWords[e.key]} ${t.settingsPages[e.page].title}`, run: () => { openSettings(e.page, e.section, e.key); } });
    }
    if (onAddProfile !== undefined) out.push({ id: "add-profile", kind: "action", label: t.addProfile, keywords: t.settingsKeywords.addProfile, run: onAddProfile });
    if (safetyCode !== undefined) out.push({ id: "safety-code", kind: "setting", label: t.safetyCode.action, keywords: t.settingsKeywords.recovery, run: () => { go({ kind: "safety-code" }); } });
    return out;
  }, [chatRows, contactNames, groupsOffered, services.ctx, invite, lock, display, backup, alerts, home, plugins, portability, onAddProfile, onIdentityClosed, safetyCode, go, openNew, openQr, openSettings, installState.kind, channels, channelSurface.rows, channelSurface.canCreate, starsOn, notesOn, foldersOn, communities.length, calls !== undefined]);
  // A pasted invitation link is explicit intent: it is offered first and leads to the sheet with the link already in place.
  const omniDynamic = useCallback((query: string): readonly OmniEntry[] => {
    const [command, ...words] = query.trim().toLowerCase().split(/\s+/);
    const kind = command === callCopy.commands.audio ? "audio" : command === callCopy.commands.video ? "video" : null;
    if (calls && command !== undefined && kind && words.length > 0 && list.status === "ready") {
      return list.value.flatMap((contact) => {
        const label = callCopy.commandLabel(command, shownName(contact));
        const entry: OmniEntry = { id: `${command}-${contact.id}`, kind: "action", label, run: () => { calls.start(contact, kind); } };
        return contact.allowCalls !== undefined && scoreEntry(entry, query) !== null ? [entry] : [];
      });
    }
    // Which Beacon addresses are allowed is for the store to say; here the text only has to look like a channel link.
    if (channels !== undefined && (parseChannelLink(query, { allowLoopbackHttp: true }) !== null || parsePosterLink(query, { allowLoopbackHttp: true }) !== null)) {
      return [{ id: "use-channel", kind: "action", label: channelsCopy.openLink, keywords: channelsCopy.keywords, run: () => { setOmniOpen(false); go(CHATS); channelSurface.openLink(query.trim()); } }];
    }
    if (groupsOffered && isBotLink(query)) {
      return [{ id: "use-bot-link", kind: "action", label: groupsCopy.scope.bot.chatStart, keywords: t.omniKeywords.useLink, run: () => { setOmniOpen(false); go(CHATS); startBotChat(query.trim()); } }];
    }
    if (ROOMS_OFFERED && parseGroupLink(query) !== null) {
      return [{ id: "use-group-link", kind: "action", label: t.omniActions.useLink, keywords: t.omniKeywords.useLink, run: () => { setOmniOpen(false); go(CHATS); openGroupLink(query); } }];
    }
    if (invite === undefined || !parseInviteLink(query).ok) return [];
    return [{ id: "use-link", kind: "action", label: t.omniActions.useLink, keywords: t.omniKeywords.useLink, run: () => { openNew("share", query.trim()); } }];
  }, [invite, openNew, calls, list, channels, openGroupLink, groupsOffered, startBotChat]);
  // Search over what this device has already decrypted, chats and groups: kept at rest only as ciphertext in this identity's vault (ADR-0208), read back after unlock, gone with the identity.
  const localSearch = useLocalSearch(services, searchStore);
  // The search function is pinned while the Omnibar is open, so a message arriving meanwhile cannot move a result under the person's finger (NV-06).
  const searchWhileOpen = useRef({ search: localSearch.search, names: contactNames, rows: chatRows });
  if (!omniOpen) searchWhileOpen.current = { search: localSearch.search, names: contactNames, rows: chatRows };
  const omniFound = useCallback((query: string): readonly OmniEntry[] => {
    const { search, names, rows } = searchWhileOpen.current;
    return search(query).map((hit, i) => {
      const n = names.of(hit.conversationId);
      const row = rows?.find((c) => c.id === hit.conversationId);
      const name = row === undefined ? hit.displayName : shownName(row);
      return {
        id: `found-${String(i)}`, kind: hit.kind, label: hit.snippet,
        detail: n === null ? name : groupsCopy.sameName.of(name, n.index, n.of),
        ...(n === null ? {} : { cue: t.omniNameCue[n.kind] }),
        // Cleared first, so the result chosen before is shown again.
        run: () => { flushSync(() => { setHitFocus(null); }); setHitFocus({ chat: hit.conversationId, messageId: hit.messageId, ctx: services.ctx }); go({ kind: "chats", chat: hit.conversationId }); },
      };
    });
  }, [go, services.ctx]);
  const openOmni = (): void => { setOmniOpen(true); };
  const trigger = <OmnibarTrigger copy={omnibarCopy} shortcut={shortcut} onOpen={openOmni} />;
  const callContact = calls && list.status === "ready" ? list.value.find((row) => row.id === calls.view?.conversationId) : undefined;
  const hasCall = calls && (calls.view !== null || calls.pending || calls.failure !== null);
  const common = {
    liveCall: hasCall ? <CallHost calls={calls} contact={callContact} name={callContact ? shownName(callContact) : callCopy.unknownContact}
      identity={profiles.length > 1 ? me?.label : undefined} /> : undefined,
    destinations: [
      { id: "chats", label: t.chats, icon: <Icon name="chat" size={20} />, ...(tabs.length === 0 || unreadCount === 0 ? {} : { badge: unreadCount }) },
      ...tabs.map((id) => ({ id, label: t.tabs[id], icon: <Icon name={TAB_ICONS[id]} size={20} /> })),
    ],
    activeDestination: destination ?? (settings === null && !savingCode ? "chats" : ""),
    onDestinationChange: openDestination, labels: shellLabels, profileControl,
    omnibarTrigger: trigger,
    omnibar: omniOpen ? <Omnibar entries={omniEntries} dynamic={omniDynamic} found={omniFound} copy={omnibarCopy} onClose={() => { setOmniOpen(false); }} /> : undefined,
  } as const;
  // A channel's code scanned where an invitation is expected opens the same sheet as an opened channel link.
  const scannedChannel = (text: string): boolean => {
    if (openGroupLink(text)) return true;
    if (groupsOffered && isBotLink(text)) { startBotChat(text.trim()); return true; }
    if (channels === undefined || (parseChannelLink(text, { allowLoopbackHttp: true }) === null && parsePosterLink(text, { allowLoopbackHttp: true }) === null)) return false;
    setNewChat(null);
    channelSurface.openLink(text);
    return true;
  };
  const channelEntries = channels === undefined ? null : (
    <section className="om-channel__actions" aria-labelledby="om-new-channels-h">
      <div><Text as="h3" size="md" weight="bold" id="om-new-channels-h">{channelsCopy.section}</Text><Text as="p" size="sm" tone="secondary">{channelsCopy.sectionLine}</Text></div>
      {channelSurface.canCreate ? <Button onClick={() => { setNewChat(null); channelSurface.openCreate(); }}><Icon name="megaphone" size={20} />{channelsCopy.newChannel}</Button> : null}
      <Button variant="quiet" onClick={() => { setNewChat(null); channelSurface.openLink(); }}><Icon name="link" size={20} />{channelsCopy.openLink}</Button>
    </section>
  );
  // Starting a conversation is an action within Chats, so it is a sheet over the place, not another place (COMPONENT_BEHAVIOR_AND_STATES.md s8).
  const newChatSheet = newChat !== null && invite !== undefined ? (
    <Sheet title={t.newConversation.title} closeLabel={t.newConversation.close} onClose={() => { setNewChat(null); }}>
      <InviteFirst
        services={services} platform={invite.platform} copy={onboardingCopy.invite} renderQr={invite.renderQr} scanQr={inviteScan.scanQr} otherCode={scannedChannel} {...(invite.shareLink ? { shareLink: invite.shareLink } : {})}
        focusChoice={newChat.focus} {...(newChat.link === undefined ? {} : { initialLink: newChat.link })} onShowQr={openQr}
        onAccepted={() => { setAcceptedAfter(chatIdsAtOpen.current); setNewChat(null); }}
      />
      {groupsOffered ? <Button variant="quiet" onClick={() => { startBotChat(""); }}>{groupsCopy.scope.bot.chatStart}</Button> : null}
      {DISCOVERY ? <FindByAddress services={services} copy={discoveryCopy.find} /> : null}
      {channelEntries}
    </Sheet>
  ) : null;

  // A send the agent asks for is put to the person on whatever screen they are (ADR-0421).
  const agentAsks = agent.pending === null ? null : <AgentSendApproval key={agent.pending.id} pending={agent.pending} />;

  if (replacingKey !== null && invite !== undefined) {
    const done = (): void => { setReplacingKey(null); };
    return (
      <>
        <AppShell
          {...common}
          conversationOpen
          onBack={done}
          list={<Text>{t.loading}</Text>}
          detail={(
            <div className="om-page">
              <SubPage label={t.backToSettings} onBack={done}>
                <RecoveryKeyStep services={services} platform={invite.platform} keyOperationId={replacingKey} copy={onboardingCopy.recovery} onConfirmed={done} />
              </SubPage>
            </div>
          )}
        />
        {agentAsks}
      </>
    );
  }
  if (place.kind === "qr" && invite !== undefined) {
    const done = (): void => { back(CHATS); };
    return (
      <>
        <AppShell
          {...common}
          conversationOpen
          onBack={done}
          list={<Text>{t.loading}</Text>}
          detail={(
            <div className="om-page">
              <SubPage label={t.backToChats} onBack={done} backEverywhere>
                <QrArea
                  services={services} platform={invite.platform} copy={onboardingCopy.invite} name={me?.label ?? t.appName} seed={qrSeed}
                  scanQr={inviteScan.scanQr} otherCode={scannedChannel} {...(invite.shareLink ? { shareLink: invite.shareLink } : {})}
                  onAccepted={() => undefined}
                />
              </SubPage>
            </div>
          )}
        />
        {inviteScan.dialog}
        {agentAsks}
      </>
    );
  }
  if (savingCode) {
    return (
      <>
        <AppShell
          {...common}
          conversationOpen
          onBack={toChats}
          list={<Text>{t.loading}</Text>}
          detail={(
            <div className="om-page">
              <SubPage label={t.backToChats} onBack={toChats}>
                <RecoveryKeyStep
                  services={services} platform={safetyCode.platform} keyOperationId={safetyCode.keyOperationId} copy={onboardingCopy.recovery}
                  onConfirmed={() => { toChats(); safetyCode.onResolved(); }}
                />
              </SubPage>
            </div>
          )}
        />
        {inviteScan.dialog}
        {newChatSheet}
        {agentAsks}
      </>
    );
  }
  if (settings !== null) {
    // "Edit all settings" (ADR-UIUX-0019): it changes only how OM looks on this device; other keys show their value where it can be
    // read here and open their own page, which keeps its explanation and confirmation.
    const displayRaw = (d: NonNullable<typeof display>, pref: Exclude<keyof DisplayPrefs, "tabs">, choices: readonly string[]): RawValue =>
      ({ value: d.value[pref], choices, set: (v: string) => { if (choices.includes(v)) d.set({ ...d.value, [pref]: v }); } });
    const rawValues: RawValues = {
      "appearance.language": { value: chosenLanguage() ?? "auto" },
      ...(display === undefined ? {} : {
        "appearance.theme": displayRaw(display, "appearance", APPEARANCES), "appearance.textSize": displayRaw(display, "textSize", TEXT_SIZES),
        "appearance.density": displayRaw(display, "density", DENSITIES), "appearance.motion": displayRaw(display, "motion", MOTIONS),
        "appearance.feel": displayRaw(display, "feel", FEELS),
        "appearance.wallpaper": displayRaw(display, "wallpaper", WALLPAPERS),
        "appearance.tabs": { value: display.value.tabs.join(", ") || "none" },
      }),
      "privacy.linkPreviews": { value: String(linkPreviews) },
      "privacy.autoShowPhotos": { value: String(autoShowPhotos) },
      ...(channels === undefined ? {} : {
        "notifications.followedChannels": { value: String(channelPrefs.get().followAlerts) },
        "notifications.ownChannels": { value: String(channelPrefs.get().ownAlerts) },
        "privacy.channelName": { value: String(channelPrefs.get().showName) },
      }),
      ...(lock === undefined ? {} : { "privacy.idleLock": { value: String(lock.idleMinutes()) } }),
    };
    // Each part of Settings, as it was before ADR-UIUX-0019, now a headed section of its page. Every rendered setting carries
    // its registered key (`settingsRegistry.ts`); a test fails on one that is not registered.
    const sectionBody = (section: SettingsSection): ReactNode => {
      switch (section) {
        case "devices": return (
          <div data-setting="devices.linked">
            <DevicesScreen services={services} copy={canUseExisting ? guestDevicesCopy : devicesCopy} showNotices={false} scanQr={inviteScan.scanQr} recoveryPaused={{ ...replaceRecoveryCopy, open: () => { openSettings("privacy", "recovery"); } }} renderQr={(payload) => <QrCode payload={payload} />} {...(invite === undefined ? {} : { copyText })} />
            {expressive === undefined ? null : <Text as="p">{expressive.copy.perDevice}</Text>}
            {devicesExtra}
            {!canUseExisting ? null : (
              <div data-setting="devices.useExisting">
                {usingExisting
                  ? <DeleteIdentityScreen services={services} unconnected={unconnected} onClosed={() => { guest.onSwitched(); onIdentityClosed(); }} switching={{ onBack: () => { setUsingExisting(false); } }} />
                  : <><Text as="p">{useExistingCopy.ask}</Text><Button variant="quiet" onClick={() => { setUsingExisting(true); }}>{useExistingCopy.open}</Button></>}
              </div>
            )}
          </div>
        );
        case "delivery": return home === undefined ? null : (
          <>
            <Tiered setting="beacon.service"><HomeScreen services={home} copy={homeCopy} showMore={false} probeKey={beaconProbe} actions={<>
                {home.repair === undefined ? null : <Tiered setting="beacon.repair"><BeaconUpdate services={home.repair} copy={beaconRepairCopy} idPrefix="om-beacon-repair" asked={cardAsked === "repair"} onDone={beaconChanged} /></Tiered>}
                {home.update === undefined ? null : <Tiered setting="beacon.update"><BeaconUpdate services={home.update} copy={beaconUpdateCopy} asked={cardAsked === "update"} startNow={cardAsked === "update-start"} onStarted={updateTaken} onDone={beaconChanged} /></Tiered>}
                {home.freeUse === undefined ? null : <Tiered setting="beacon.freeUse"><FreeUse services={home.freeUse} copy={freeUseCopy} /></Tiered>}
            </>} {...(invite === undefined ? {} : { copyText })} facts={<HomeFacts key={home.current.baseUrl ?? ""} client={services.client} ctx={services.ctx} copy={onboardingCopy.home} alwaysOpen configured={home.current.baseUrl !== undefined} />} /></Tiered>
            {home.calls === undefined ? null : <Tiered setting="beacon.calls"><BeaconUpdate services={home.calls} copy={beaconCallsCopy} idPrefix="om-beacon-calls" /></Tiered>}
            {home.storage === undefined ? null : <Tiered setting="beacon.files"><BeaconUpdate services={home.storage} copy={beaconStorageCopy} idPrefix="om-beacon-storage" /></Tiered>}
            {home.beacons === undefined ? null : <Tiered setting="beacon.extras"><BeaconList services={home.beacons} copy={beaconListCopy} /></Tiered>}
            {home.guests === undefined ? null : <Tiered setting="beacon.guests"><GuestsList services={home.guests} /></Tiered>}
            {home.more === undefined ? null : <Tiered setting="beacon.moreServices"><MoreServices services={home} more={home.more} copy={homeCopy} {...(onUseExisting === undefined ? {} : { onUseExisting })} {...(invite === undefined ? {} : { copyText })} startOpen={moveAsked} /></Tiered>}
            {agentAsks}
          </>
        );
        case "protection": return (
          <>
            <Tiered setting="privacy.protectionLevel"><ProtectionScreen services={services} copy={protectionCopy} /></Tiered>
            <Tiered setting="privacy.readReceipts"><ReadReceiptsSetting services={services} copy={conversationCopy.readReceipts} /></Tiered>
            {services.presence === undefined ? null : <Tiered setting="privacy.presence"><PresenceSetting services={services} copy={conversationCopy.presence.setting} /></Tiered>}
            <Tiered setting="privacy.linkPreviews"><LinkPreviewSetting on={linkPreviews} onChange={setLinkPreviews} copy={conversationCopy.attachments.linkPreview.setting} /></Tiered>
            <Tiered setting="privacy.autoShowPhotos"><PhotoSetting on={autoShowPhotos} onChange={setAutoShowPhotos} copy={conversationCopy.attachments.photo.setting} /></Tiered>
            <Tiered setting="privacy.contactSharing"><ContactSharingSetting services={services} copy={conversationCopy.contactCard.setting} /></Tiered>
            <Tiered setting="privacy.forwardSender"><ForwardingSetting services={services} name="showSender" copy={conversationCopy.forwardSettings.showSender} /></Tiered>
            <Tiered setting="privacy.forwardMyName"><ForwardingSetting services={services} name="allowMyName" copy={conversationCopy.forwardSettings.allowMyName} /></Tiered>
            {channels === undefined ? null : <Tiered setting="privacy.channelName"><ChannelSetting name="showName" onChanged={channelsChanged} /></Tiered>}
            {agentAsks}
          </>
        );
        case "agent": return agentStore === undefined ? null : <Tiered setting="devices.agent"><AgentSettings services={services} host={agent} /></Tiered>;
        case "bots": return <Tiered setting="devices.bots"><GroupBots services={services} copy={groupsCopy} /></Tiered>;
        // Lock and Appearance hold settings of two tiers; each screen shows only the current pass's own.
        case "lock": return lock === undefined ? null : <LockScreen services={lock} />;
        case "display": return display === undefined ? null : <DisplayScreen services={display} {...(wallpaperKv === undefined ? {} : { photo: { on: wall.all, use: (file: Blob) => wall.usePhotoFor(null, file), clear: wall.clearAll } })} />;
        case "backup": return backup === undefined ? null : <Tiered setting="storage.backupFile"><BackupScreen services={backup} /></Tiered>;
        case "alerts": return alerts === undefined ? null : (
          <>
            <Tiered setting="notifications.closedAppAlerts"><AlertsScreen services={services} alerts={sound.alerts ?? alerts} copy={hostBridge() === undefined ? alertsCopy : appAlertsCopy} calls={calls !== undefined} /></Tiered>
            <Tiered setting="notifications.sound"><MessageSoundSetting on={sound.on} onChange={sound.setOn} /></Tiered>
            {channels === undefined ? null : (
              <>
                <Tiered setting="notifications.followedChannels"><ChannelSetting name="followAlerts" onChanged={channelsChanged} /></Tiered>
                <Tiered setting="notifications.ownChannels"><ChannelSetting name="ownAlerts" onChanged={channelsChanged} /></Tiered>
              </>
            )}
            {keyOn("notifications.chats") ? <Tiered setting="notifications.chats"><NotificationTypes value={notifyTypes} onChange={setNotifyTypes} groups={keyOn("notifications.rooms")} /></Tiered> : null}
            {agentAsks}
          </>
        );
        case "plugins": return plugins === undefined ? null : <Tiered setting="advanced.plugins"><PluginSettings service={plugins} copy={pluginsCopy} /></Tiered>;
        case "history": return portability === undefined ? null : <Tiered setting="storage.importExport"><Portability service={portability} copy={portabilityCopy} {...(canCopySecret ? { copySecret } : {})} /></Tiered>;
        case "help": return <HelpScreen {...(invite === undefined ? {} : { copyText })} />;
        case "madeOf": return <Tiered setting="help.madeOf"><MadeOf /></Tiered>;
        case "support": {
          const shareCap = invite?.platform.share();
          return (
            <SupportOm
              {...(invite === undefined ? {} : { onInvite: () => { openNew("share"); }, copyText })}
              {...(shareCap === undefined || shareCap.state === "unavailable" ? {} : { share: (content) => shareCap.api.share(content) })}
            />
          );
        }
        case "about": return <AboutApp install={installState} {...(invite === undefined ? {} : { copyText })} />;
        case "beaconSees": return home === undefined ? null : <Tiered setting="beacon.whatItSees"><BeaconSees /></Tiered>;
        case "storageUsed": return <Tiered setting="storage.used"><StorageUsed /></Tiered>;
        case "pool": return pool === undefined ? null : <Tiered setting="storage.pool"><StoragePoolScreen pool={pool} {...(poolScan === undefined ? {} : { scanQr: poolScan })} /></Tiered>;
        case "diagnostics": return <Tiered setting="advanced.diagnostics"><Diagnostics {...(display === undefined ? {} : { theme: display.value.appearance })} {...(invite === undefined ? {} : { copyText })} /></Tiered>;
        case "rawEditor": return <Tiered setting="advanced.editAll"><EditAllSettings isOn={keyOn} values={rawValues} onOpen={(key) => { const e = settingEntry(key); if (e !== undefined) openSettings(e.page, e.section, key); }} /></Tiered>;
        case "delete": return onIdentityClosed === undefined ? null : <Tiered setting="profile.delete"><DeleteIdentityScreen services={services} unconnected={unconnected} onClosed={onIdentityClosed} guest={guest?.active === true} ownChannels={channels?.getSnapshot().channels.filter((ch) => ch.own).length ?? 0} {...deleting} /></Tiered>;
        case "photo": return null; // on the profile card (ADR-0357)
        case "addProfile": return onAddProfile === undefined ? null : (
          <ul className="om-menu__list">
            <li>
              <button type="button" className="om-menu__row" data-setting="profile.addProfile" onClick={onAddProfile}>
                <span className="om-menu__icon" aria-hidden="true"><Icon name="userPlus" size={22} /></span>
                <span className="om-menu__text"><span className="om-menu__title">{t.settingsProfile.addAnother}</span><span className="om-menu__hint">{t.settingsProfile.addAnotherHint}</span></span>
                <Icon name="plus" size={20} />
              </button>
            </li>
          </ul>
        );
        case "recovery": return <Tiered setting="privacy.recoveryKey"><RecoveryScreen services={services} copy={recoveryCopy} approve={{ copy: approveRecoveryCopy, renderQr: (payload) => <QrCode payload={payload} /> }} {...(invite ? { replace: { copy: replaceRecoveryCopy, onStarted: setReplacingKey } } : {})} /></Tiered>;
      }
    };
    const shown = settings === "menu" ? [] : sectionsOf(settings).filter((s) => sectionOn[s]);
    const second = place.kind === "settings" && place.more === true && settings !== "menu";
    // Each page shows its sections twice (ADR-UIUX-0019): at the top with their Tier 1 settings (Tier 3 on Advanced), and in the
    // folded "More" at the bottom with their Tier 2 settings. A section with nothing in a pass is left out of it.
    const sectionsIn = (pass: SettingsPass): readonly SettingsSection[] => shown.filter((s) => SETTINGS_REGISTRY.some((e) => e.section === s && keyOn(e.key) && passOfTier(e.tier) === pass));
    const top = sectionsIn("top");
    const more = sectionsIn("more");
    // These parts have no title of their own at level one (lock and appearance drop theirs under "More"), so moving their
    // headings down under the page's title would skip a level.
    const headsAtTwo = (pass: SettingsPass, section: SettingsSection): boolean =>
      ["beaconSees", "storageUsed", "pool", "agent", "bots", "diagnostics", "rawEditor", "support", "about"].includes(section) || (pass === "more" && (section === "lock" || section === "display"));
    // A page showing only such a part still needs its own level-one heading.
    const titled = second || settings === "profile" || shown.length > 1 || shown.some((s) => headsAtTwo("top", s));
    // Every part carries its own heading, so a section adds none (two headings with one name would read twice).
    const passSection = (pass: SettingsPass, section: SettingsSection) => (
      <section key={section} className={section === "delete" ? "om-settings-section om-settings-section--danger" : "om-settings-section"} data-settings-section={section}>
        <SettingsPassProvider value={pass}><HeadingShift value={titled && !headsAtTwo(pass, section) ? 1 : 0}>{sectionBody(section)}</HeadingShift></SettingsPassProvider>
      </section>
    );
    // A return from the vendor's sign-in (ADR-0349) finishes in a Tier 2 part of the Beacon page: show that part here then,
    // without changing the address, whose query the return still needs.
    const inline = settings === "beacon" && signInReturned && !second;
    const back2 = (): void => { back(second ? { kind: "settings", page: settings as SettingsPage } : { kind: "settings", page: "menu" }); };
    return (
      <>
        <AppShell
          {...common}
          conversationOpen={settings !== "menu"}
          onBack={back2}
          list={(
            <SettingsMenu searchField={mode === "compact"}
              page={settings} onOpen={(page) => { openSettings(page); }} pages={ALL_PAGES.filter(pageOn)} sectionOn={sectionOn}
              name={name} address={myAddress} photo={mine.photo}
              onSafetyCode={safetyCode === undefined ? undefined : () => { go({ kind: "safety-code" }); }}
              onBack={mode === "compact" ? toChatsRoot : undefined}
            />
          )}
          detail={settings === "menu" ? <div className="om-page om-page--empty"><span className="om-empty-art" aria-hidden="true"><Icon name="settings" size={72} /></span></div> : (
            <div className="om-page">
              <SubPage key={second ? `${settings}/more` : settings} label={second ? t.backTo(t.settingsPages[settings].title) : t.backToSettings} onBack={back2} backEverywhere={second}>
                <div className="om-stack om-settings-page" data-settings-page={settings}>
                  {second ? (
                    <>
                      <Text as="h1" size="xl" weight="bold">{t.settingsMoreTitles[settings]}</Text>
                      <div className="om-stack" data-settings-pass="more">{more.map((section) => passSection("more", section))}</div>
                    </>
                  ) : (
                    <>
                      {titled ? <Text as="h1" size="xl" weight="bold">{t.settingsPages[settings].title}</Text> : null}
                      {settings === "profile" ? (
                        <div className="om-settings-profile">
                          <span className="om-settings-profile__avatar" data-setting="profile.photo">
                            <PhotoPicker name={name} photo={mine.photo} copy={t.photo.picker} size="lg" onPick={changePhoto} onRemove={() => { changePhoto(null); }} />
                            {photoProblem ? <span role="alert" className="om-photo-picker__problem">{t.photo.failed}</span> : null}
                          </span>
                          <span className="om-menu__text"><span className="om-menu__title">{name}</span><span className="om-menu__hint">{myAddress ?? t.settingsProfile.noAddress}</span></span>
                        </div>
                      ) : null}
                      {settings === "profile" && DISCOVERY && invite !== undefined ? <MyAddress services={services} platform={invite.platform} copy={discoveryCopy.mine} /> : null}
                      <div className="om-stack" data-settings-pass="top">{top.map((section) => passSection("top", section))}</div>
                      {more.length === 0 ? null : inline ? <div className="om-stack" data-settings-pass="more">{more.map((section) => passSection("more", section))}</div> : (
                        <ul className="om-menu__list om-settings-second">
                          <li>
                            <button type="button" className={settings === "profile" ? "om-menu__row om-menu__row--danger" : "om-menu__row"} data-settings-more onClick={() => { go({ kind: "settings", page: settings, more: true }); }}>
                              <span className="om-menu__text"><span className="om-menu__title">{t.settingsMoreTitles[settings]}</span></span>
                              <Icon name="chevron" size={20} />
                            </button>
                          </li>
                        </ul>
                      )}
                    </>
                  )}
                </div>
              </SubPage>
            </div>
          )}
        />
        {inviteScan.dialog}
        {newChatSheet}
        {agentAsks}
      </>
    );
  }
  switchChat.current = (by) => {
    if (split === null) return false;
    const order = pinnedFirst(showArchived ? split.archived : inFolder(withChannels(split.shown, channelSurface.rows), folder), pinned ?? new Set()).map((c) => c.id);
    const at = selected === null ? -1 : order.indexOf(selected);
    const next = order[at < 0 ? (by === 1 ? 0 : order.length - 1) : at + by];
    if (next === undefined) return false;
    select(next);
    return true;
  };
  // Every chat and group by the name its row shows, for the lists that look across them (starred, files).
  const labelOf = (c: ConversationSummary): string => { const n = contactNames.of(c.id); return n === null ? shownName(c) : groupsCopy.sameName.of(shownName(c), n.index, n.of); };
  const fileChats = (chatRows ?? []).map((c) => ({ id: c.id, name: labelOf(c), group: selectedIsGroup(c.id) }));
  const people = () => (list.status === "ready" ? list.value.map((contact) => ({ contact, label: labelOf(contact) })) : []);
  const emptyInviteFirst = reconnectContacts.length === 0 && list.status === "ready" && list.value.length === 0 && groups.groups.length === 0 && groups.invites.length === 0 && heldGroups.held.invitations.length === 0 && heldGroups.held.overflow.invites === 0 && heldGroups.held.overflow.replies === 0 && invite !== undefined && incoming?.token == null && channelSurface.rows.length === 0;
  return (
    <>
      <LiveSharing services={services} chats={list.status === "ready" ? list.value : []} location={capture?.location} copy={conversationCopy.attachments.live} onOpen={(id) => { select(id); }} />
      <AppShell
        {...common}
        conversationOpen={selected !== null}
        onBack={toChats}
        list={place.kind === "requests" ? (
          <RequestsPage services={services} requests={requests} contacts={requestContacts} backLabel={t.backToChats} onBack={toChats} />
        ) : destination !== null ? (
          <>
            <header className="om-page-head om-page-head--row">
              {tabs.includes(destination)
                ? (mode === "compact" ? meControl : null)
                : <IconButton label={t.backToChats} icon={<Icon name="back" />} onClick={toChats} />}
              <Text as="h1" size="xl" weight="bold">{t.tabs[destination]}</Text>
              <span className="om-page-head__actions">
                {destination === "people" && invite !== undefined ? <IconButton label={t.newConversation.action} icon={<Icon name="userPlus" />} onClick={() => { openNew("share"); }} /> : null}
              </span>
            </header>
            {list.status === "loading" ? <div className="om-page"><Text>{t.loading}</Text></div> : null}
            {list.status === "failed" ? <div className="om-page"><Text role="alert">{t.loadFailed}</Text></div> : null}
            {list.status !== "ready" ? null : destination === "people" ? (
              <PeopleView people={people()} onOpen={select} copy={destinationCopy.people} />
            ) : destination === "calls" ? (calls === undefined ? null : (
              <CallsView entries={callLog.log.entries} people={people()} groups={fileChats.filter((c) => c.group)} onOpen={select} onCall={(contact, kind) => { calls.start(contact, kind); }} onClear={callLog.clear} copy={destinationCopy.calls} />
            )) : (
              <FilesView services={services} copy={destinationCopy.files} chats={fileChats}
                // Cleared first, so that asking for the same message again brings it into view again.
                onOpen={(chat, message) => { flushSync(() => { setHitFocus(null); }); setHitFocus({ chat, messageId: message, ctx: services.ctx }); select(chat); }} />
            )}
          </>
        ) : place.kind === "communities" ? (
          <CommunityList services={services} copy={groupsCopy} communities={communities} backLabel={t.backToChats} onBack={toChats} onOpen={(group) => { select(asConversationId(group)); }} />
        ) : (
          <>
            <header className="om-page-head om-page-head--row">
              {mode === "compact" ? meControl : null}
              <Text as="h1" size="xl" weight="bold">{t.chats}</Text>
              <span className="om-page-head__actions">
                {/* On a phone the two ways to start are icons beside the title (ADR-UIUX-0023); wider screens have room for words. */}
                {groupsOffered ? (mode === "compact" ? <IconButton label={groupsCopy.newGroup.action} icon={<Icon name="users" />} onClick={startNewGroup} />
                  : <Button variant="quiet" onClick={startNewGroup}><Icon name="users" size={20} />{groupsCopy.newGroup.action}</Button>) : null}
                {invite !== undefined && !emptyInviteFirst ? (mode === "compact" ? <IconButton label={t.newConversation.action} icon={<Icon name="plus" />} onClick={() => { openNew("share"); }} />
                  : <Button variant="quiet" onClick={() => { openNew("share"); }}><Icon name="plus" size={20} />{t.newConversation.action}</Button>) : null}
              </span>
            </header>
            {share === null ? null : (
              <section className="om-page om-stack" aria-labelledby="om-share-h">
                <Text as="h2" size="lg" weight="bold" id="om-share-h">{t.shareIn.title}</Text>
                <Text as="p" tone="secondary">{t.shareIn.what(share.files.length, share.text !== "")}</Text>
                {share.skipped > 0 ? <p role="alert">{t.shareIn.skipped(share.skipped)}</p> : null}
                <Button variant="quiet" onClick={clearShare}>{t.shareIn.cancel}</Button>
              </section>
            )}
            <SystemAlerts
              onShowing={setAlertShowing}
              joins={joins === null ? undefined : { count: joins.count, devices: joins.devices, group: joins.group, occurrence: joins.occurrence, open: () => { setPageAsked((n) => ({ chat: joins.chat, n: (n?.n ?? 0) + 1 })); select(joins.chat); } }}
              freeUse={home?.freeUse} update={home?.update} onUpdate={() => { setCardAsked("update-start"); openSettings("beacon", "delivery", "beacon.update"); }}
              repair={home?.repair} onRepair={() => { setCardAsked("repair"); openSettings("beacon", "delivery", "beacon.repair"); }}
              onMove={home?.more === undefined ? undefined : () => { setMoveAsked(true); openSettings("beacon", "delivery", "beacon.moreServices"); }}
              guest={guest !== undefined && (guest.stage === "bar" || (guest.closesAt !== undefined && guest.stage !== "send_waits")) ? {
                closing: guest.closesAt !== undefined, occurrence: String(guest.closesAt ?? "setup"),
                body: <GuestBar variant="bar" signIn={guestSignIn} copy={onboardingCopy.relay.cloudflare.signIn} onFinished={guest.onFinished} {...(onUseExisting === undefined ? {} : { onUseExisting })} {...(guest.closesAt === undefined ? {} : { closesAt: guest.closesAt })} />,
              } : undefined}
            />
            {ROOMS_OFFERED ? <HeldGroupInvites
              copy={groupsCopy} chats={list.status === "ready" ? list.value : []} groupsReady={groups.available || groupsSetup === undefined}
              held={heldGroups.held} onOpen={() => { setGroupsGateOpen("invitation"); }} onAcknowledge={heldGroups.acknowledge}
            /> : null}
            {groupsOffered ? (
              <GroupRejoinRequests services={services} copy={groupsCopy} rejoin={groups.rejoin} invites={groups.invites} chats={list.status === "ready" ? list.value : []}
                onChanged={groups.refresh} {...(groups.available ? {} : { onEnable: () => { setGroupsGateOpen("rejoin"); } })} />
            ) : null}
            {ROOMS_OFFERED && groups.available ? <GroupInvites key={services.ctx.profileId} services={services} copy={groupsCopy} invites={groups.invites} groupIds={groups.groups.map((g) => g.conversationId)} chats={list.status === "ready" ? list.value : []} onAnswered={groups.refresh} /> : null}
            {ROOMS_OFFERED && groups.available ? (
              <GroupStatus
                copy={groupsCopy} states={groupEvents.states} scope="all"
                inviteName={(id) => { const i = groups.invites.find((x) => x.id === id); return i === undefined ? null : (list.status === "ready" ? (() => { const c = list.value.find((x) => x.id === i.relationshipId); return c === undefined ? null : shownName(c); })() : null); }}
                groupName={(id) => groups.groups.find((g) => g.conversationId === id)?.name ?? null}
                onDismissUndeliverable={groupEvents.dismissUndeliverable} onDismissSettingBlocked={groupEvents.dismissSettingBlocked} onDismissAdmitBlocked={groupEvents.dismissAdmitBlocked} onSendAnyway={sendAnyway}
              />
            ) : null}
            {alerts === undefined || alertShowing ? null : <AlertsAsk alerts={sound.alerts ?? alerts} ready={(chatRows?.length ?? 0) > 0 || [...digests.values()].some((d) => d.incomingAt.length > 0)} />}
            {incoming?.token != null ? (
              <section className="om-page om-stack">
                <AcceptInvite
                  key={incoming.token} services={services} copy={onboardingCopy.incoming} token={incoming.token}
                  autoAccept={incoming.autoAccept === true}
                  onSending={() => { chatsBeforeAccept.current = list.status === "ready" ? list.value.map((c) => c.id) : []; }}
                  onAccepted={() => { incoming.onAccepted(chatsBeforeAccept.current); }} onDecline={incoming.onDeclined}
                />
              </section>
            ) : null}
            {invite === undefined ? null : (
              <div className="om-page" hidden={reconnectContacts.length === 0 && !lockedContacts}>
                <ReconnectContacts services={services} copy={reconnectCopy} contacts={reconnectContacts} inviteLink={invite.shareLink ?? ((link) => link)} copyText={copyText} onOpen={select} {...(lockedContacts ? { locked: { ...lostDevicesCopy.contacts, locked: reconnectCopy.locked } } : {})} />
              </div>
            )}
            <RequestsOnTop services={services} requests={requests} contacts={requestContacts} heading={t.requestsHeading} onOpen={() => { go({ kind: "requests" }); }} />
            {list.status === "loading" ? <div className="om-page"><Text>{t.loading}</Text></div> : null}
            {list.status === "failed" ? <div className="om-page"><Text role="alert">{t.loadFailed}</Text></div> : null}
            {emptyInviteFirst && !(showNotes && notesOn) ? (
              <div className="om-page">
                <OmMark size="4rem" className="om-empty-mark" />
                <InviteFirst
                  services={services} platform={invite.platform} copy={onboardingCopy.invite} renderQr={invite.renderQr} scanQr={inviteScan.scanQr} otherCode={scannedChannel} {...(invite.shareLink ? { shareLink: invite.shareLink } : {})}
                  onAccepted={() => undefined} onShowQr={openQr}
                />
                {DISCOVERY ? <FindByAddress services={services} copy={discoveryCopy.find} /> : null}
              </div>
            ) : null}
            {calls && list.status === "ready" ? calls.notices.slice(-1).filter((notice) => notice.atMs > callLog.log.clearedAt).map((notice) => {
              const contact = list.value.find((row) => row.id === notice.conversationId);
              if (!contact) return null;
              return <div className="om-page" key={notice.callSessionId}>
                <Button variant="quiet" onClick={() => { select(contact.id); }}>{callCopy.missedFrom(shownName(contact))}</Button>
              </div>;
            }) : null}
            {statusArea.screen !== null ? statusArea.screen : showNotes && notesOn ? (
              <NotesScreen notes={notes} copy={conversationCopy} draft={drafts.get(NOTES_DRAFT_ID as ConversationId) ?? ""} onDraftChange={(next) => { writeDraft(NOTES_DRAFT_ID as ConversationId, next); }}
                onAdd={(text) => { if (notes.length < MAX_NOTES) keepNotes([...notes, { id: crypto.randomUUID(), at: Date.now(), text }]); }}
                onRemove={(id) => { keepNotes(notes.filter((n) => n.id !== id)); }}
                {...(invite === undefined ? {} : { onCopyText: copyText })} onBack={() => { setShowNotes(false); }} />
            ) : split !== null && !emptyInviteFirst ? (showStarred && starsOn ? (
              <StarredList services={services} stars={starred} copy={conversationCopy} onBack={() => { setShowStarred(false); }}
                chats={fileChats}
                // Cleared first, so that asking for the same message again brings it into view again.
                onOpen={(chat, message) => { flushSync(() => { setHitFocus(null); }); setHitFocus({ chat, messageId: message, ctx: services.ctx }); select(chat); }}
                onUnstar={(chat, message) => { setStar(starKey(chat, message), false); }} />
            ) : showArchived ? (
              <section className="om-conv-archived" aria-labelledby="om-conv-archived-h">
                <div className="om-page om-conv-archived__head">
                  <Button variant="quiet" onClick={() => { setShowArchived(false); }}>{conversationCopy.list.hideArchived}</Button>
                  <Text as="h2" size="md" weight="bold" id="om-conv-archived-h">{conversationCopy.list.archivedLabel}</Text>
                </div>
                <ConversationList key="archived" organizeFor={organizeFor} pinned={pinned ?? undefined} markedUnread={markedUnread ?? undefined} conversations={pinnedFirst(split.archived, pinned ?? new Set())} selectedId={selected} onSelect={select} copy={{ ...conversationCopy, list: { ...conversationCopy.list, label: conversationCopy.list.archivedLabel } }} digests={digests} drafts={drafts} unread={unread} marks={groupRows.marks} tags={groupRows.tags} sameNameCopy={groupsCopy.sameName} muted={mutedNow} mentioned={mentioned} />
              </section>
            ) : (
              <>
                {statusArea.row}
                {communities.length === 0 ? null : (
                  <div className="om-page om-status-row">
                    <button type="button" className="om-status-row__open" onClick={() => { go({ kind: "communities" }); }}>
                      <span className="om-status-row__title">{groupsCopy.community.list}</span>
                      <Icon name="chevron" size={20} />
                    </button>
                  </div>
                )}
                {!foldersOn ? null : <FolderBar folders={folders} selectedId={folder?.id ?? null} onSelect={setFolderId} onEdit={() => { setFolderSheet({ chat: null }); }} copy={conversationCopy.folders} />}
                <ConversationList key={`chats:${folder?.id ?? ""}`} organizeFor={organizeFor} pinned={pinned ?? undefined} markedUnread={markedUnread ?? undefined} conversations={pinnedFirst(inFolder(withChannels(split.shown, channelSurface.rows), folder), pinned ?? new Set())} selectedId={selected} onSelect={select} copy={folder === undefined ? conversationCopy : { ...conversationCopy, list: { ...conversationCopy.list, empty: conversationCopy.folders.empty } }} digests={new Map([...digests, ...channelSurface.digests])} drafts={drafts} unread={new Map([...unread, ...channelSurface.unread])} marks={new Map([...groupRows.marks, ...channelSurface.marks])} markIcons={channelSurface.markIcons} tags={groupRows.tags} sameNameCopy={groupsCopy.sameName} muted={mutedNow} mentioned={mentioned} />
                {split.archived.length === 0 ? null : <ListRow label={conversationCopy.list.showArchived(split.archived.length)} onOpen={() => { setShowArchived(true); }} />}
                {!starsOn || starred.size === 0 ? null : <ListRow label={conversationCopy.star.title} onOpen={() => { setShowStarred(true); }} />}
                {!notesOn ? null : <ListRow label={conversationCopy.notes.title} onOpen={() => { setShowNotes(true); }} />}
              </>
            )) : null}
          </>
        )}
        detail={
          selected === null ? <div className="om-page om-page--empty"><span className="om-empty-art om-empty-art--mark"><OmMark size="6rem" /></span></div> : channelOpen ? channelSurface.detail : selectedIsGroup(selected) ? (
            <GroupChat
              onSendAnyway={sendAnyway}
              sharing={{ renderQr: invite?.renderQr ?? (() => null), copyText, linkFor: (text) => { askGroupPasses(text, true); return webGroupLink(text, globalThis.location.origin, groupPassesFor(text, true)); }, ...(shareSheet === undefined || shareSheet.state === "unavailable" ? {} : { share: (content) => shareSheet.api.share(content) }) }}
              key={selected} services={chatServices} copy={groupsCopy} groupId={asGroupId(selected)} chats={list.status === "ready" ? list.value : []}
              pageRequest={pageAsked !== null && pageAsked.chat === selected ? pageAsked.n : 0}
              expressive={expressive} attachmentCopy={conversationCopy.attachments} forwardCopy={conversationCopy.forward}
              callBar={groupCall === undefined ? undefined : <RoomCallHost call={groupCall} groupId={asGroupId(selected)} services={services} />}
              onBack={toChats} onLeft={() => { groups.refresh(); toChats(); }} refreshKey={groupTick} onChanged={groups.refresh} events={groupEvents}
              rejoinReviews={groups.rejoin.reviews.filter((r) => r.conversationId === asGroupId(selected))}
              onReply={(target) => { setReplies((m) => new Map(m).set(selected, target)); }} replyingTo={replies.get(selected)?.messageId ?? null} onReplyGone={() => { endReply(selected); }}
              onCopyText={copyMessage}
              focusMessageId={hitFocus !== null && hitFocus.chat === selected && hitFocus.ctx === services.ctx ? hitFocus.messageId : undefined}
              mute={muteFor(selected)}
              archive={archiveFor(selected)}
              organize={organizeFor(selected)}
              stars={starsFor(selected)}
              topicAttention={attentionFor(asConversationId(selected))}
              readUpTo={seen?.get(selected)}
            />
          ) : (
            <ConversationView key={selected} sameName={contactNames.of(selected)}
              {...(showPhotoCard ? { footer: <GuestPhotoCard inviter={peerName} onPick={changePhoto} onLater={() => { snoozePhotoCard(services.ctx.profileId, Date.now()); setPhotoCardTick((n) => n + 1); }} /> } : {})} sameNameCopy={groupsCopy.sameName} services={chatServices} conversationId={selected} copy={conversationCopy} recoveryCopy={recoveryCopy.contact} onBack={toChats} expressive={expressive} mute={muteFor(selected)} archive={archiveFor(selected)} organize={organizeFor(selected)} wallpaper={wallpaperFor(selected)} stars={starsFor(selected)} readUpTo={seen?.get(selected)} {...(richTextFor === undefined ? {} : { richTextFor })}
              callActions={calls === undefined ? undefined : (contact) => contact.allowCalls === undefined ? null : (
                <div className="om-call__controls">
                  <IconButton label={callCopy.audio} icon={<Icon name="phone" />} onClick={() => { calls.start(contact, "audio"); }} />
                  <IconButton label={callCopy.video} icon={<Icon name="video" />} onClick={() => { calls.start(contact, "video"); }} />
                </div>
              )}
              calls={calls === undefined ? undefined : callsInChat(callLog.log, asConversationId(selected)).map((entry) => ({ key: entry.id, at: entry.at, line: <CallTimelineLine entry={entry} copy={callLogCopy} /> }))}
              onChatCleared={() => { callLog.clearChat(asConversationId(selected)); }}
              onCopyText={copyMessage}
              onReply={(target) => { setReplies((m) => new Map(m).set(selected, target)); }} replyingTo={replies.get(selected)?.messageId ?? null} onReplyGone={() => { endReply(selected); }} focusMessageId={hitFocus !== null && hitFocus.chat === selected && hitFocus.ctx === services.ctx ? hitFocus.messageId : undefined} />
          )
        }
        composerZone={channelOpen ? channelSurface.composer : selected !== null && selectedIsGroup(selected) ? (
          <GroupComposer
            key={selected} services={services} copy={groupsCopy} groupId={asGroupId(selected)} draft={drafts.get(selected) ?? ""} {...(scheduleControl === undefined ? {} : { schedule: scheduleControl })}
            expressive={expressive} attachmentCopy={conversationCopy.attachments}
            {...(capture === undefined ? {} : { capture })} staged={staged.get(selected) ?? NO_STAGED}
            onStagedChange={(next) => { setStaged((m) => new Map(m).set(selected, next)); }} linkPreviews={linkPreviews}
            onDraftChange={(next, sent) => { writeDraft(selected, next, sent); }}
            onSent={() => { setGroupTick((n) => n + 1); groups.refresh(); }}
            replyTo={replies.get(selected) ?? null} onCancelReply={() => { endReply(selected); }} onRestoreReply={(target) => { setReplies((m) => new Map(m).set(selected, target)); }}
            {...(mode === "compact" ? { trailing: <OmnibarTrigger variant="icon" copy={omnibarCopy} onOpen={openOmni} /> } : {})}
            {...(shared.has(selected) ? { incoming: shared.get(selected) as readonly PickedFile[], onIncomingTaken: () => { setShared((m) => { const n = new Map(m); n.delete(selected); return n; }); } } : {})}
          />
        ) : guest?.stage === "send_waits" && selected !== null ? (
          <GuestBar variant="composer" signIn={guestSignIn} copy={onboardingCopy.relay.cloudflare.signIn} onFinished={guest.onFinished} {...(onUseExisting === undefined ? {} : { onUseExisting })} {...(guest.closesAt === undefined ? {} : { closesAt: guest.closesAt })} />
        ) : selected === null || (list.status === "ready" && list.value.some((c) => c.id === selected && c.relationship === "restored")) ? undefined : contactOf(selected)?.lost === true ? (
          // Said before anything is typed: this chat can never send again, and a new invite brings it back (ADR-0352).
          <div className="om-guest om-guest--composer">
            <p className="om-guest__text" role="status">{conversationCopy.lost.line(peerName ?? "")}</p>
            {invite === undefined ? null : <Button onClick={() => { openNew("share"); }}>{conversationCopy.lost.invite}</Button>}
          </div>
        ) : (
          <Composer
            key={selected} services={services} conversationId={selected} copy={conversationCopy} {...(peerName === undefined ? {} : { peerName })} {...(peerAccount === undefined ? {} : { peerAccount })} {...(scheduleControl === undefined ? {} : { schedule: scheduleControl })} draft={drafts.get(selected) ?? ""}
            onDraftChange={(next, sent) => { writeDraft(selected, next, sent); }}
            {...(capture === undefined ? {} : { capture })} staged={staged.get(selected) ?? NO_STAGED}
            onStagedChange={(next) => { setStaged((m) => new Map(m).set(selected, next)); }}
            onSentAway={(sent) => {
              setStaged((m) => new Map(m).set(selected, (m.get(selected) ?? []).filter((i) => !sent.fileIds.includes(i.id))));
              setReplies((m) => { if (sent.replyTo === undefined || m.get(selected)?.messageId !== sent.replyTo) return m; const n = new Map(m); n.delete(selected); return n; });
            }}
            {...(shared.has(selected) ? { incoming: shared.get(selected) as readonly PickedFile[], onIncomingTaken: () => { setShared((m) => { const n = new Map(m); n.delete(selected); return n; }); } } : {})}
            replyTo={replies.get(selected) ?? null} onCancelReply={() => { endReply(selected); }} onRestoreReply={(target) => { setReplies((m) => new Map(m).set(selected, target)); }}
            linkPreviews={linkPreviews && !disappearing}
            {...(expressive !== undefined && list.status === "ready" && list.value.some((c) => c.id === selected && c.relationship === "active") ? { expressive } : {})}
            {...(mode === "compact" ? { trailing: <OmnibarTrigger variant="icon" copy={omnibarCopy} onOpen={openOmni} /> } : {})}
          />
        )}
      />
      {inviteScan.dialog}
      {newChatSheet}
      {switchSheet}
      {!foldersOn || folderSheet === null ? null : folderSheet.chat === null
        ? <EditFoldersSheet folders={folders} copy={conversationCopy.folders} onChange={changeFolders} onClose={() => { setFolderSheet(null); }} />
        : <ChatFoldersSheet folders={folders} chat={folderSheet.chat} name={chatName(folderSheet.chat)} copy={conversationCopy.folders} onChange={changeFolders} onClose={() => { setFolderSheet(null); }} />}
      {blockContact === undefined ? null : (
        <Sheet title={shownName(blockContact)} closeLabel={conversationCopy.list.actions.close} onClose={() => { setBlockAsk(null); }}>
          <BlockRow services={services} summary={blockContact} copy={conversationCopy.contact.block} bare={blockContact.blocked !== true} {...(blockContact.blocked === true ? {} : { onCancel: () => { setBlockAsk(null); } })} />
        </Sheet>
      )}
      {channelSurface.sheets}
      <ChatWallpaperLayer value={wall.value} photo={wall.photo} />
      {newGroupOpen && list.status === "ready" ? (
        <Sheet title={groupsCopy.newGroup.action} closeLabel={groupsCopy.newGroup.close} onClose={closeNewGroup}>
          <NewGroup services={services} copy={groupsCopy} chats={list.value} kept={newGroupDraft} onCreated={() => { groups.refresh(); closeNewGroup(); }} />
        </Sheet>
      ) : null}
      {botChatAsked === null || !groups.available ? null : (
        <Sheet title={groupsCopy.scope.bot.chatStart} closeLabel={groupsCopy.newGroup.close} onClose={() => { setBotChatAsked(null); }}>
          <BotChatStart key={`${services.ctx.profileId}:${botChatAsked.link}`} services={services} copy={groupsCopy} initialLink={botChatAsked.link}
            onStarted={(id) => { setBotChatAsked(null); groups.refresh(); select(id as string as ConversationId); }} />
        </Sheet>
      )}
      {groupLink === null || !ROOMS_OFFERED ? null : groups.available ? (
        <GroupLinkJoin key={`${services.ctx.profileId}:${groupLink}`} services={services} copy={groupsCopy} text={groupLink} onClose={closeGroupLink} onAsked={groups.refresh}
          onOpenGroup={(id) => { closeGroupLink(); select(id as string as ConversationId); }} />
      ) : groupsSetup === undefined ? null : <GroupsGate setup={groupsSetup} copy={groupsLoadCopy} newGroup={false} onClose={closeGroupLink} />}
      {groupsGateOpen !== null && groupsSetup !== undefined ? <GroupsGate setup={groupsSetup} copy={groupsLoadCopy} newGroup={groupsGateOpen === "new_group"} onClose={() => { setGroupsGateOpen(null); }} /> : null}
      <LiveRegion>{selected === null ? "" : t.conversationOpened}</LiveRegion>
      {agentAsks}
    </>
  );
}

const takeChannelLink = (): void => { setPendingChannel(null); };

/** Channels sit among the chats, newest first. */
const withChannels = (chats: readonly ConversationSummary[], channelRows: readonly ConversationSummary[]): readonly ConversationSummary[] =>
  (channelRows.length === 0 ? chats : newestFirst([...chats, ...channelRows]));

/**
 * A page opened from a menu: a round arrow beside the heading (like X's settings), no words. Phones only: beside the list (900 px and
 * up) there is nothing to go back to. The arrow carries its name for screen readers and a circle highlight for sighted users.
 */
/** A row under the chat list, in the same shape as the status row. */
function ListRow({ label, onOpen }: { readonly label: string; readonly onOpen: () => void }) {
  return (
    <div className="om-page om-list-row">
      <button type="button" className="om-status-row__open" onClick={onOpen}>
        <span className="om-status-row__title">{label}</span>
        <Icon name="chevron" size={20} />
      </button>
    </div>
  );
}

function SubPage({ label, onBack, backEverywhere, children }: { readonly label: string; readonly onBack: () => void; /** Also beside the list: the page is deeper than a list row. */ readonly backEverywhere?: boolean; readonly children: ReactNode }) {
  return (
    <div className={backEverywhere === true ? "om-subpage om-subpage--deep" : "om-subpage"}>
      <IconButton className="om-subpage__back" label={label} icon={<Icon name="back" />} onClick={onBack} />
      <div className="om-subpage__body">{children}</div>
    </div>
  );
}

/** The pages as they were before ADR-UIUX-0019, now sections: their old names and words keep search finding them. */
const sectionTitles = (): Readonly<Record<SettingsSection, { readonly title: string; readonly words: string }>> => ({
  photo: { title: t.settingsNames["profile.photo"], words: t.settingsWords["profile.photo"] },
  addProfile: { title: t.addProfile, words: `${t.settingsProfile.addAnother} ${t.settingsKeywords.addProfile}` },
  delete: { title: t.settingsDeleteIdentity, words: `${t.settingsProfile.danger} ${t.settingsKeywords.deleteIdentity}` },
  alerts: { title: t.settingsAlerts, words: t.settingsKeywords.alerts },
  lock: { title: t.settingsLock, words: t.settingsKeywords.lock },
  protection: { title: t.settingsProtection, words: t.settingsKeywords.protection },
  recovery: { title: t.settingsRecovery, words: t.settingsKeywords.recovery },
  backup: { title: t.settingsBackup, words: t.settingsKeywords.backup },
  history: { title: t.settingsHistory, words: t.settingsKeywords.history },
  devices: { title: t.settingsDevices, words: t.settingsKeywords.devices },
  display: { title: t.settingsDisplay, words: t.settingsKeywords.display },
  delivery: { title: t.settingsHome, words: t.settingsKeywords.delivery },
  help: { title: t.settingsHelp, words: t.settingsKeywords.help },
  about: { title: t.settingsAbout.heading, words: t.settingsKeywords.about },
  madeOf: { title: madeOfCopy.title, words: t.settingsKeywords.madeOf },
  support: { title: supportCopy.heading, words: t.settingsKeywords.support },
  beaconSees: { title: t.beaconSees.heading, words: t.settingsKeywords.beaconSees },
  storageUsed: { title: t.storageUsed.heading, words: t.settingsKeywords.storageUsed },
  pool: { title: t.settingsNames["storage.pool"], words: t.settingsKeywords.pool },
  agent: { title: t.settingsNames["devices.agent"], words: t.settingsKeywords.agent },
  bots: { title: t.settingsNames["devices.bots"], words: t.settingsKeywords.bots },
  plugins: { title: t.settingsPlugins, words: t.settingsKeywords.plugins },
  diagnostics: { title: t.settingsNames["advanced.diagnostics"], words: t.settingsKeywords.diagnostics },
  rawEditor: { title: t.settingsNames["advanced.editAll"], words: t.settingsKeywords.rawEditor },
});
const sectionsPage = (section: SettingsSection): SettingsPageId => ALL_PAGES.find((p) => sectionsOf(p).includes(section)) ?? "help";

/** Everything a page can be found by, besides its title: its hint and words, its sections' old names, its registered settings' words. */
function settingsSearchWords(page: SettingsPageId, on: Readonly<Record<SettingsSection, boolean>>): string {
  const c = t.settingsPages[page];
  const titles = sectionTitles();
  const sections = sectionsOf(page).filter((s) => on[s]).map((s) => `${titles[s].title} ${titles[s].words}`);
  const settings = SETTINGS_REGISTRY.filter((e) => e.page === page && on[e.section]).map((e) => t.settingsWords[e.key]);
  return [c.hint, c.words, ...sections, ...settings].join(" ");
}

/** Each page's own glyph: none repeats anywhere in Settings (settingsIcons.test.ts). */
export const PAGE_ICON: Readonly<Record<SettingsPageId, IconName>> = {
  profile: "user", notifications: "bell", privacy: "shield", storage: "archive", devices: "devices", appearance: "display", beacon: "beacon", help: "help", advanced: "sliders",
};

/**
 * The main list in three tinted groups, so it scans at a glance (ADR-UIUX-0019 amendment): your messages (blue), this device
 * (teal) and OM and its service (violet). The tints are the theme's accent turned round the colour wheel, so they follow any
 * theme and light or dark; Profile and Advanced stay neutral. The names always carry the meaning, never the colour.
 */
export const PAGE_GROUPS: readonly (readonly SettingsPageId[])[] = [["notifications", "privacy", "storage"], ["devices", "appearance"], ["beacon", "help"]];
const TINTS = ["blue", "teal", "violet"] as const;
export const PAGE_TINT: Readonly<Partial<Record<SettingsPageId, (typeof TINTS)[number]>>> =
  Object.fromEntries(PAGE_GROUPS.flatMap((g, i) => g.map((p) => [p, TINTS[i] ?? "blue"])));

/**
 * Settings (ADR-UIUX-0019): the profile card, the seven main-list rows and a small Advanced row. Reached from the profile area,
 * not a tab: Chats stays the compact root. Typing anywhere searches it, by the new names and the old ones.
 */
function SettingsMenu({ searchField, page, onOpen, pages, sectionOn, name, address, photo, onSafetyCode, onBack }: {
  readonly photo?: string | undefined;
  /** A phone searches settings here; a wide window has the top bar's search, which finds them too. */
  readonly searchField: boolean;
  /** On a phone, the way back to Chats is a button at the top (nothing sits at the bottom but search). */
  readonly onBack?: (() => void) | undefined;
  readonly page: SettingsPage; readonly onOpen: (p: SettingsPageId) => void; readonly pages: readonly SettingsPageId[];
  readonly sectionOn: Readonly<Record<SettingsSection, boolean>>; readonly name: string; readonly address: string | undefined; readonly onSafetyCode: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  const matches = (text: string): boolean => terms.every((w) => text.toLowerCase().includes(w));
  const searching = terms.length > 0;
  const found = (p: SettingsPageId): boolean => matches(`${t.settingsPages[p].title} ${settingsSearchWords(p, sectionOn)}${p === "profile" ? ` ${name} ${address ?? ""}` : ""}`);
  const main = MAIN_LIST.filter((p) => pages.includes(p) && (!searching || found(p)));
  // While searching, Profile and Advanced show as ordinary rows when they match; otherwise the card and the small row stand apart.
  const extra = searching ? (["profile", "advanced"] as const).filter((p) => pages.includes(p) && found(p)) : [];
  const shown: readonly SettingsPageId[] = [...main, ...extra];
  const nothing = searching && shown.length === 0;

  // Type to search: a letter typed while nothing else takes text goes to the search field (the keypress then lands in it).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.key === " ") return;
      const el = e.target as HTMLElement | null;
      if (el !== null && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest("[role=dialog]") !== null)) return;
      search.current?.focus();
    };
    globalThis.addEventListener("keydown", onKey);
    return () => { globalThis.removeEventListener("keydown", onKey); };
  }, []);
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Escape") { setQuery(""); return; }
    if (e.key !== "Enter") return;
    const first = shown[0];
    if (first !== undefined) onOpen(first);
  };
  const row = (p: SettingsPageId, small = false) => (
    <li key={p}>
      <button type="button" className={small ? "om-menu__row om-menu__row--small" : "om-menu__row"} data-tint={PAGE_TINT[p]} aria-current={page === p ? "page" : undefined} onClick={() => { onOpen(p); }}>
        <span className="om-menu__icon" aria-hidden="true"><Icon name={PAGE_ICON[p]} size={22} /></span>
        <span className="om-menu__text"><span className="om-menu__title">{t.settingsPages[p].title}</span><span className="om-menu__hint">{t.settingsPages[p].hint}</span></span>
        <Icon name="chevron" size={20} />
      </button>
    </li>
  );
  return (
    <nav aria-label={t.settingsHeading} className="om-menu">
      <header className="om-page-head om-page-head--row">
        {onBack === undefined ? null : <IconButton label={t.backToChats} icon={<Icon name="back" />} onClick={onBack} />}
        <Text as="h1" size="xl" weight="bold">{t.settingsHeading}</Text>
      </header>
      {!searchField ? null : <div className="om-page om-menu__search">
        <label className="om-search">
          <span className="om-search__icon" aria-hidden="true"><Icon name="search" size={20} /></span>
          <span className="om-visually-hidden">{t.settingsSearch.label}</span>
          <input
            ref={search} type="search" className="om-search__input" value={query} placeholder={t.settingsSearch.label} enterKeyHint="go"
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => { setQuery(e.target.value); }} onKeyDown={onSearchKey}
          />
        </label>
      </div>}
      {!searching ? (
        <button type="button" className="om-menu__row om-settings-card" aria-current={page === "profile" ? "page" : undefined} aria-label={t.settingsProfile.open(name, address ?? t.settingsProfile.noAddress)} onClick={() => { onOpen("profile"); }}>
          <span className="om-settings-card__avatar" aria-hidden="true"><Avatar name={name} photo={photo} /></span>
          <span className="om-menu__text"><span className="om-menu__title">{name}</span><span className="om-menu__hint">{address ?? t.settingsProfile.noAddress}</span></span>
          <Icon name="chevron" size={20} />
        </button>
      ) : null}
      {onSafetyCode !== undefined && !searching ? (
        <section className="om-page" aria-label={t.safetyCode.action}>
          <div className="om-card">
            <Text as="p">{t.safetyCode.reminder}</Text>
            <Button variant="primary" onClick={onSafetyCode} data-setting="privacy.safetyCode"><Icon name="file" size={20} />{t.safetyCode.action}</Button>
          </div>
        </section>
      ) : null}
      {searching ? <ul className="om-menu__list">{shown.map((p) => row(p))}</ul> : PAGE_GROUPS.map((group) => {
        const rows = group.filter((p) => shown.includes(p));
        return rows.length === 0 ? null : <ul key={group.join()} className="om-menu__list om-menu__list--group">{rows.map((p) => row(p))}</ul>;
      })}
      {!searching && pages.includes("advanced") ? <ul className="om-menu__list om-menu__list--advanced">{row("advanced", true)}</ul> : null}
      {nothing ? <p className="om-page om-menu__none" role="status">{t.settingsSearch.none(query.trim())}</p> : null}
      <div className="om-page om-stack">
        <CopyNotice />
      </div>
    </nav>
  );
}
