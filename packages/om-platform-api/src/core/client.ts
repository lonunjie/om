import type { ConversationId, MessageId, OperationId, ProfileExecutionContext, ProfileId } from "./ids";
import type { CoreIntent } from "./intents";
import type { OutcomeClass } from "./outcome";
import type { AttachmentApi } from "./attachments";
import type { ExpressiveApi } from "./expressive";
import type { GroupApi } from "./groups";
import type { PrivacyPolicyLevel } from "./intents";
import type { DevicesView, HistoryTransferView, LinkOfferView, LinkRequestView, RecoveryApprovalOfferView, RecoveryStatusView } from "./devices";
import type { AgentsView, CallNotice, CallView, AttachmentPlanView, ConfirmationView, DirectOfferView, ConversationSummary, ConversationView, HomeSummary, IntroductionLoad, IntroductionRequest, InviteView, AddressView, ContactSharingView, AddressLookupView, AddressCheckView, PendingOperationView, ProfileSummary, PresenceView, ReadReceiptsView, SeenMarksView, SyncedView, ReconnectContactView, RecoveryKeyView, EvidenceView } from "./views";

export interface GetConversationView { readonly kind: "GetConversationView"; readonly ctx: ProfileExecutionContext; readonly conversationId: ConversationId }
export interface GetConversationList { readonly kind: "GetConversationList"; readonly ctx: ProfileExecutionContext }
export interface GetProfileList { readonly kind: "GetProfileList" }
export interface GetIntroductions { readonly kind: "GetIntroductions"; readonly ctx: ProfileExecutionContext }
export interface GetRecoveryKey { readonly kind: "GetRecoveryKey"; readonly ctx: ProfileExecutionContext; readonly keyOperationId: OperationId }
export interface GetInvite { readonly kind: "GetInvite"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
/** This profile's published addresses (ADR-0290). */
export interface GetAddresses { readonly kind: "GetAddresses"; readonly ctx: ProfileExecutionContext }
export interface GetContactSharing { readonly kind: "GetContactSharing"; readonly ctx: ProfileExecutionContext }
/** The mailboxes this install polls for these chats (ADR-0311): a chat's relationship mailboxes, a Room's route queues (its amendment); lowercase hex, sorted. Only the host's push quieting uses them; never shown. */
export interface GetConversationMailboxes { readonly kind: "GetConversationMailboxes"; readonly ctx: ProfileExecutionContext; readonly conversationIds: readonly ConversationId[] }
/** The result of a FindAddress operation (`null` until it finished, or once used or expired). */
export interface GetAddressLookup { readonly kind: "GetAddressLookup"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
/** Check an address as typed, locally. */
export interface CheckAddress { readonly kind: "CheckAddress"; readonly ctx: ProfileExecutionContext; readonly text: string }
export interface GetHomeSummary { readonly kind: "GetHomeSummary"; readonly ctx: ProfileExecutionContext }
export interface GetDevices { readonly kind: "GetDevices"; readonly ctx: ProfileExecutionContext }
/** The request produced by a RequestDeviceLink operation (`null` until Core has one). */
export interface GetLinkRequest { readonly kind: "GetLinkRequest"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
/** The offer produced by an OfferDeviceLink operation. */
export interface GetLinkOffer { readonly kind: "GetLinkOffer"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
/** Progress of the same-owner history transfer of the latest device link (`null` when none was announced). */
export interface GetHistoryTransfer { readonly kind: "GetHistoryTransfer"; readonly ctx: ProfileExecutionContext }
/** The controller's recovery approval offer produced by an OfferRecoveryApproval operation (`null` until Core has one). */
export interface GetRecoveryApprovalOffer { readonly kind: "GetRecoveryApprovalOffer"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
export interface GetRelationshipRestore { readonly kind: "GetRelationshipRestore"; readonly ctx: ProfileExecutionContext }
export interface GetRecoveryStatus { readonly kind: "GetRecoveryStatus"; readonly ctx: ProfileExecutionContext }
/** The nonce an `IssueConfirmation` operation produced (`null` once expired or unknown). */
export interface GetConfirmation { readonly kind: "GetConfirmation"; readonly ctx: ProfileExecutionContext; readonly operationId: OperationId }
/** Whether first-contact requests from strangers are currently being dropped. */
export interface GetIntroductionLoad { readonly kind: "GetIntroductionLoad"; readonly ctx: ProfileExecutionContext }
/** How a file of `size` bytes may travel, before anything is sealed or sent. */
export interface PlanAttachment { readonly kind: "PlanAttachment"; readonly ctx: ProfileExecutionContext; readonly size: number }
/** The direct offers of this profile, newest last. */
export interface GetCallView { readonly kind: "GetCallView"; readonly ctx: ProfileExecutionContext }
export interface GetCallNotices { readonly kind: "GetCallNotices"; readonly ctx: ProfileExecutionContext }
export interface GetDirectOffers { readonly kind: "GetDirectOffers"; readonly ctx: ProfileExecutionContext }
/** This person's own privacy level on this device (Recommended until they change it). Local, never sent. */
export interface GetPrivacyLevel { readonly kind: "GetPrivacyLevel"; readonly ctx: ProfileExecutionContext }
/** Read receipts on this device (ADR-0388). Local, never sent. */
export interface GetReadReceipts { readonly kind: "GetReadReceipts"; readonly ctx: ProfileExecutionContext }
export interface GetSeenMarks { readonly kind: "GetSeenMarks"; readonly ctx: ProfileExecutionContext }
/** Drafts, mute, archive, pins, stars, folders and the look as they stand across this account's devices (ADR-0429). */
export interface GetSynced { readonly kind: "GetSynced"; readonly ctx: ProfileExecutionContext }
export interface GetPresence { readonly kind: "GetPresence"; readonly ctx: ProfileExecutionContext }
/** A profile photo as a data URL (ADR-0357): a contact's, or with no `conversationId` this person's own. `null` when there is none. */
export interface GetPhoto { readonly kind: "GetPhoto"; readonly ctx: ProfileExecutionContext; readonly conversationId?: ConversationId }
/** This account's agent connections (ADR-0421): this device's with its chats, and the other devices'. */
export interface GetAgents { readonly kind: "GetAgents"; readonly ctx: ProfileExecutionContext }
/** The report built from picked messages of one chat or group (ADR-0436; the `report-content` action). Reading it sends nothing. */
export interface GetEvidencePackage {
  readonly kind: "GetEvidencePackage";
  readonly ctx: ProfileExecutionContext;
  readonly conversationId: ConversationId;
  readonly messageIds: readonly MessageId[];
  /** Off unless the person asks: a saved copy does not disappear. */
  readonly includeDisappearing?: boolean;
}
export type CoreQuery =
  | GetConversationView | GetConversationList | GetProfileList | GetIntroductions | GetRecoveryKey | GetInvite | GetHomeSummary
  | GetDevices | GetLinkRequest | GetLinkOffer | GetHistoryTransfer | GetRecoveryStatus | GetRelationshipRestore | GetRecoveryApprovalOffer | GetConfirmation | GetIntroductionLoad
  | PlanAttachment | GetDirectOffers | GetPrivacyLevel | GetReadReceipts | GetSeenMarks | GetSynced | GetPresence | GetCallView | GetCallNotices | GetAddresses | GetContactSharing | GetAddressLookup | CheckAddress | GetConversationMailboxes | GetPhoto | GetAgents | GetEvidencePackage;

export interface QueryResultMap {
  GetConversationView: ConversationView;
  GetConversationList: readonly ConversationSummary[];
  GetProfileList: readonly ProfileSummary[];
  GetIntroductions: readonly IntroductionRequest[];
  /** `null` once the key was confirmed stored (or never existed): Core never shows it again. */
  GetRecoveryKey: RecoveryKeyView | null;
  GetInvite: InviteView | null;
  GetAddresses: readonly AddressView[];
  GetContactSharing: ContactSharingView;
  GetConversationMailboxes: readonly string[];
  GetAddressLookup: AddressLookupView | null;
  CheckAddress: AddressCheckView;
  GetHomeSummary: HomeSummary;
  GetDevices: DevicesView;
  GetLinkRequest: LinkRequestView | null;
  GetLinkOffer: LinkOfferView | null;
  GetHistoryTransfer: HistoryTransferView | null;
  GetRecoveryStatus: RecoveryStatusView;
  GetRelationshipRestore: readonly ReconnectContactView[];
  GetRecoveryApprovalOffer: RecoveryApprovalOfferView | null;
  GetConfirmation: ConfirmationView | null;
  GetIntroductionLoad: IntroductionLoad;
  PlanAttachment: AttachmentPlanView;
  GetDirectOffers: readonly DirectOfferView[];
  GetCallView: CallView | null;
  GetCallNotices: readonly CallNotice[];
  GetPrivacyLevel: PrivacyPolicyLevel;
  GetReadReceipts: ReadReceiptsView;
  GetSeenMarks: SeenMarksView;
  GetSynced: SyncedView;
  GetPresence: PresenceView;
  GetPhoto: string | null;
  GetAgents: AgentsView;
  GetEvidencePackage: EvidenceView;
}
export type QueryResult<Q extends CoreQuery> = QueryResultMap[Q["kind"]];

export type Unsubscribe = () => void;

/** Dispatch resolves to a handle, never to success: success is whatever outcome Core reports. */
export interface OperationHandle { readonly operationId: OperationId; readonly profileId: ProfileId }

export interface CoreClient {
  dispatch(intent: CoreIntent): Promise<OperationHandle>;
  /** Emits the current outcome immediately, then every change. Observing never creates an operation. */
  observe(ctx: ProfileExecutionContext, operationId: OperationId, listener: (outcome: OutcomeClass) => void): Unsubscribe;
  query<Q extends CoreQuery>(query: Q): Promise<QueryResult<Q>>;
  /** Emits on each change after subscription (use `query` for the initial value). */
  subscribe<Q extends CoreQuery>(selector: Q, listener: (result: QueryResult<Q>) => void): Unsubscribe;
  /** All operations for the profile reconstructed from the durable log (pending, committed, rejected). Used after restart. */
  pendingOperations(ctx: ProfileExecutionContext): Promise<readonly PendingOperationView[]>;
  /** Files, voice notes and location cards need a delivery service that holds files; a client without one leaves this out. */
  readonly attachments?: AttachmentApi;
  /** Ordinary groups (ADR-0177). Absent on a client with no group support; present but `available() === false` on a build without the engine. */
  readonly groups?: GroupApi;
  readonly expressive?: ExpressiveApi;
}
