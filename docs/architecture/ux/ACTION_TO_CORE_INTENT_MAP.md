# OM UI Action → Core Intent Map

- **Status:** canonical boundary guidance under ADR-0159
- **Purpose:** ensure the UI Action Registry never becomes protocol authority or a generic string-RPC escape hatch

## Rule

```text
input binding
   → semantic UI action
   → typed Core intent/query OR local presentation operation OR PlatformAdapter capability
   → Core/platform validates and returns explicit state
   → UI renders that state
```

The names below are conceptual typed intents. Implementation APIs may use different type names, but they must preserve the same authority boundary and parameter typing.

## Messaging and content

| UI action | Core/platform mapping | Notes |
|---|---|---|
| `open-conversation` | local navigation + `GetConversationView(conversation_id)` | no protocol mutation |
| `send-message` | `SendMessage(conversation_id, compose_intent)` | Core creates canonical event/session material at send time |
| `retry-message` | `RetryDelivery(message_or_event_id)` | retry same logical object; Core decides eligibility |
| `attach-media` | PlatformAdapter picker/camera → local stage → `PrepareAttachment` as needed | file picker/camera is platform-owned |
| `send-attachments-direct` | `SendAttachmentsDirect(conversation_id, attachments)` | oversize file offered straight to the other person; the message is sent at once and only the file waits (G-O1); shown only when the host reports a direct channel |
| `withdraw-direct-offer` | `WithdrawDirectOffer(message_id)` | takes an unserved direct offer back; Core decides state |
| `download-attachment` | `FetchAttachment(blob_id, policy)` | BlobID/ciphertext rules remain Core/storage authority |
| `start-live-location` | `StartLiveLocation(conversation_id, point, duration)` (ADR-0405) | one-to-one; started by a press; 15 minutes, 1 hour or 8 hours |
| `update-live-location` | `UpdateLiveLocation(conversation_id, message_id, point)` (ADR-0405) | sent by the app while on screen, only for a share this device started |
| `stop-live-location` | `StopLiveLocation(conversation_id, message_id, note)` (ADR-0405) | a visible Stop, and at the end time |
| `send-status` | `SendStatus(conversation_id, text, until)` (ADR-0405) | one per picked person; text only; a day |
| `edit-message` | `EditMessage(target_event_id, rich_text)` | authorization/expiry checked by Core |
| `set-read-receipts` | `SetReadReceipts(on)` (ADR-0388) | one switch for both directions, this device only; refused above Recommended |
| `mark-conversation-seen` | `MarkConversationSeen(conversation_id)` (ADR-0388, ADR-0409) | the chat or group is open in a visible window; tells the account's other devices how far it was read, and sends a read receipt only while receipts are on; nothing above Recommended |
| `set-presence` | `SetPresence(on)` (ADR-0403) | online and last seen; one switch for both directions, this device only; off by default; refused above Recommended |
| `delete-message` | typed local-delete or canonical delete/redaction intent according to requested scope | UI must label scope honestly |
| `react-message` | `SetReaction(target_event_id, reaction)` | Core validates capability/epoch |
| `reply-message` | local compose state references source; `SendMessage` carries reply metadata at send | swiping is only one binding |
| `forward-message` | `CreateForwardComposeIntent(source, destination)` | provenance/policy retained as architecture defines; `marked` (starts from the account's choice, on unless turned off) says "Forwarded from" and the first writer's own name on the new message, and no source ID (ADR-0440, ADR-0442) |
| `set-forwarding` | `SetSynced(forwarding)` | one of the account's two choices about forwarding, carried to its other devices (ADR-0442) |
| `schedule-message` | `ScheduleComposeIntent(profile, conversation, compose_intent, due_time)` | device-local V1; no pre-encryption/fanout |
| `edit-scheduled-message` | `UpdateScheduledComposeIntent(id, changes)` | before release only |
| `cancel-scheduled-message` | `CancelScheduledComposeIntent(id)` | local/profile-scoped |
| `create-poll` | typed poll create intent | canonical event body per messenger baseline |
| `vote-poll` | typed poll vote intent | Core handles close/order/authorization |
| `close-poll` | typed poll close intent | no UI clock authority |
| `set-disappearing-policy` | `ChangeConversationRetentionPolicy(...)` | bounded by architecture policy |
| `view-once-open` | typed content-lifecycle intent/query | UI cannot promise remote erasure |
| `create-link-preview` | privacy-policy-gated preview request | failure-neutral; Maximum Privacy may disable |
| `add-sticker` | `AddSticker(label, image)` (ADR-0474) | a picture made into a sticker on this device; Core strips metadata and checks the limits; nothing is sent |
| `remove-sticker` | `RemoveSticker(item_id)` (ADR-0474) | deletes one of the person's own stickers on this device; copies already sent stay |
| send a pack in a chat | `ExportPackFile(pack_id)` → `SendAttachments` (ADR-0254, ADR-0474) | an ordinary attachment; the receiver reviews it before installing |
| search GIFs and send one | host request to the provider the person turned on, then `SendAttachments` (ADR-0475) | nothing is asked of a provider before it is turned on; the receiver contacts nobody |
| `save-gif` | `SaveGif(title, credit, gif)` (ADR-0478) | sealed and kept on this device; nothing is sent |
| `remove-gif` | `RemoveGif(id)` (ADR-0478) | deletes the saved copy on this device |

## People, discovery and onboarding

| UI action | Mapping | Notes |
|---|---|---|
| `scan-invite-qr` | PlatformAdapter Camera → `ParseInvite` / intro flow | QR possession is not relationship authority |
| `accept-invite` | typed Invite/IntroGate/MessageRequest flow | Core enforces uses/expiry/revocation |
| `find-address` | `FindAddress` (ADR-0290) | only on the person's press; sends nothing to the person found; Core verifies the descriptor is for exactly that address |
| `request-contact-by-address` | `RequestContactByAddress` (ADR-0290) | only after the found name, a changed key or a look-alike was shown |
| `publish-address` / `unpublish-address` | `PublishAddress` / `RevokeInvite` (ADR-0290) | a reusable invite with an alias-specific key; taking it down closes its tickets |
| `share-contact` | `ShareContact(person_id, scope, conversation_id, introduce)` (ADR-0401, ADR-0435) | only a card its subject let contacts share; provenance is preserved; scope `full` only; `introduce` (off unless chosen) signs a referral the subject can see |
| `set-contact-sharing` | `SetContactSharing(enabled)` (ADR-0401) | off by default; turning it off stops every card already shared |
| `connect-contact-card` | `ConnectContactCard(conversation_id, message_id)` (ADR-0401) | only on the person's press; sends the ordinary message request |
| record a video message | PlatformAdapter Camera + Microphone → `SendAttachments` with `videoNote` (ADR-0402) | camera asked only on the press; reviewed before sending |
| `send-message-request` | typed MessageRequest intent | request constraints stay canonical |
| `accept-message-request` | `AcceptIntroduction(request_id)` | relationship transition is Core-owned; the requester is `unverified` and the relationship `ACCEPTED_UNBOUND` until both bindings verify (ADR-0181) |
| `block-person` | `BlockPerson(person_id, scope, confirmation)` | local/provider/capability effects explicit; `confirmation` is a Core-issued single-use nonce from `IssueConfirmation("BlockPerson", person_id)` (ADR-0181); a sender whose request is pending is blocked by dropping the request and remembering their intro key (ADR-0295) |
| `unblock-person` | `UnblockPerson(person_id)` | clears a local block on an established contact (ADR-0319); not destructive, no confirmation; messages dropped while blocked and the destroyed LAN seed are not restored |
| `delete-contact` | `DeleteContact(conversation_id)` (ADR-0476) | removes the contact and chat from the account's devices after the UI's own confirm; the contact is not told; refused while blocked |
| `report-content` | `BuildEvidencePackage(selection, disclosure_scope)` + chosen external/provider report adapter | no mandatory global OM moderator implied; picked messages become a file the person saves or shares, built by Core (ADR-0436). The external form stays with an empty selection: on a message request it blocks first, in a contact's details it only links the form (ADR-0295) |
| `switch-identity-profile` | `SwitchIdentityProfile(profile_id)` presentation namespace switch | no logout/rekey/cross-profile heuristic |
| `choose-home-tier` | provisioning/Home typed workflow | T0–T4 semantics are provider architecture-owned |
| `choose-client-origin` | distribution/platform choice | sponsor cannot silently force its own client origin |

## Rooms, Spaces, Topics and Publication

| UI action | Mapping | Notes |
|---|---|---|
| `open-space` / `open-room` / `open-topic` | local navigation + Core view query | organization is presentation; authority stays object-local |
| `create-topic` | typed topic create intent | persistent TopicID where supported |
| `move-message-to-topic` | typed `message.topic.set` intent | authorization/convergence checked by Core |
| `invite-to-room/space` | typed invite/capability intent | UI displays real scope |
| `remove-member` | group control intent | authority checked by current Room state |
| `manage-space-role` | Space control/delegated intent | no hidden transitive permission magic |
| `follow-publication` | account-private/local/provider subscription state | follower is not Publication member |
| `publish-post` | typed PublicationEvent create intent | public signed object, not private Room message |
| `retract-publication-post` | typed Publication tombstone/retraction | UI says retracted, never promises Internet erasure |

## Calls

| UI action | Mapping | Notes |
|---|---|---|
| `start-audio-call` | `StartCall(target, audio)` | route chosen automatically |
| `start-video-call` | `StartCall(target, video)` + just-in-time camera capability | no camera activation before intent/permission |
| `answer-call-*` | `AnswerCall(call_session_id, media_kind)` | native call surfaces bind to same intent |
| `decline-call` | `DeclineCall(call_session_id)` | |
| `end-call` | `EndCall(call_session_id)` | |
| `join-group-call` | `JoinCall(call_session_id)` | distinct from ringing every member |
| `set-call-muted` | local media/Core call-state intent | platform mic capability remains adapter-owned |
| `set-camera-enabled` | local media/Core call-state intent + PlatformAdapter permission | |

## Devices, recovery and trust

| UI action | Mapping | Notes |
|---|---|---|
| `view-security-details` | Core query only | no mutation |
| `mark-verified-by-user` | typed local/account-private verification record | does not claim real-world identity beyond user's check |
| `suspend-device` | `SuspendDevice(device_id)` | immediate quarantine semantics distinct from revocation |
| `finalize-device-revocation` | typed account-control transition | may require authorization; UI shows pending/frozen state |
| `add-device` | typed device-link/authorization workflow | security-critical |
| `start-recovery` | `StartRecovery(scope, custodian)` | identity/history/provider scopes remain distinct |
| `cancel/veto-recovery` | typed recovery veto intent | exact timing rules are Core authority |
| `change-protection-profile` | `ChangePrivacyPolicy(profile)` | Recommended/Hardened/Maximum/Custom; never crypto downgrade |
| `change-provider` | typed provider migration/config intent | AccountID continuity preserved |
| `close-identity` | `CloseIdentity(account_id, confirmation)` (ADR-0294) | "Delete this identity"; Core signs the AccountRetirement only when this device alone holds the vote; the host then retires the profile's Home queues (`ClosedIdentityQueues`) and wipes the device; the UI says it can't be undone and that contacts keep their copies |

## Settings and OwnMessenger

Many settings are local/profile-private presentation state and do not require a Core security intent. Examples: theme, density, tab exposure, experience profile, haptic intensity and permitted key bindings. When a setting affects privacy, notification routing, provider policy, retention, protection profile, recovery, device authority or conversation capabilities, it must bind to the corresponding typed Core/domain intent rather than writing UI preferences directly into canonical state.

## Omnibar and voice

Omnibar, command palette and voice produce **candidate semantic actions plus typed targets**. They never directly invoke protocol methods. Normal registry preconditions, confirmation, authentication and Core rejection states still apply.

No learned model or LLM can mark a target confirmed, lower a risk class, bypass required confirmation, or convert a bare entity query into a hidden side-effecting verb.
