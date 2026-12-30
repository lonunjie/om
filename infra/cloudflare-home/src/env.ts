// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DescriptorStore } from "./descriptors";
import type { IntroGate } from "./intro";
import type { KeyPool } from "./keys";
import type { BlobSpool } from "./blobs";
import type { MailboxQueue } from "./queue";
import type { PushHub } from "./push";
import type { RecoveryStore } from "./recovery";
import type { SfuRoom } from "./sfu";
import type { UsageMeter } from "./usage";
import type { GuestRegistry } from "./guests";
import type { PublicationMirror } from "./publications";
import type { RoomFanout } from "./rooms";

/** Bindings. A Home holds only hashes of the capabilities it was handed; its one optional secret is the forwarder token (OM_REALTIME_APP_TOKEN, a Workers secret). */
export interface Env {
  readonly QUEUES: DurableObjectNamespace<MailboxQueue>;
  readonly KEYS: DurableObjectNamespace<KeyPool>;
  readonly DESCRIPTORS: DurableObjectNamespace<DescriptorStore>;
  readonly INTRO: DurableObjectNamespace<IntroGate>;
  /** The blob spool (om.blob.spool.v1). Absent in a deployment whose configuration predates it: the feature is then neither advertised nor served. */
  readonly BLOBS?: DurableObjectNamespace<BlobSpool>;
  /**
   * The owner's own R2 bucket for the blob spool (ADR-0419 decision 8, ADR-0422 section 4). No release binds it: enabling R2 may need a
   * payment card, so only the owner adds it. Bound: the spool takes a full 16 MiB piece and keeps the bytes here.
   */
  readonly OM_STORE?: R2Bucket;
  /** The RecoveryStore (om.recovery.store.v1, ADR-0201): one object for the whole Home. Absent in a deployment whose configuration predates it: the feature is then neither advertised nor served. */
  readonly RECOVERY?: DurableObjectNamespace<RecoveryStore>;
  /** The push hub (om.relay.push.v1, ADR-0210): one object for the whole Home. Absent in a deployment whose configuration predates it: the feature is then neither advertised nor served. */
  readonly PUSH?: DurableObjectNamespace<PushHub>;
  /** The self-kept usage counter of the personal profile (one object for the whole Home). Absent: the usage read is neither advertised nor served and nothing is shed. */
  readonly USAGE?: DurableObjectNamespace<UsageMeter>;
  /** The guest registry (om.sponsorship.v1, ADR-0354): one object for the whole Home. Absent in a deployment whose configuration predates it: guests are then neither advertised nor hosted. The same object keeps the owner's device admissions (om.devices.v1, ADR-0377). */
  readonly GUESTS?: DurableObjectNamespace<GuestRegistry>;
  /** `1` turns on review and tester links (om.review.links.v1, ADR-0461). Unset in every release: only a Beacon kept for review sets it. */
  readonly OM_REVIEW?: string;
  /** How many days a tester account lasts (1 to 30, default 7). */
  readonly OM_REVIEW_ACCOUNT_DAYS?: string;
  /** The app the owner page builds links for; unset, the owner types it on the page. */
  readonly OM_REVIEW_APP?: string;
  /** `0` turns guest hosting off even where it is bound and admission is configured. */
  readonly OM_SPONSORSHIP?: string;
  /** The publication mirror of the owner's channels (om.publication.mirror.v1, ADR-0365); `OM_PUBLICATIONS=0` switches it off. */
  readonly PUBLICATIONS?: DurableObjectNamespace<PublicationMirror>;
  readonly OM_PUBLICATIONS?: string;
  /** The group queues (om.room.fanout.v1, ADR-0332, ADR-0420): one object for the whole Home; `OM_ROOMS=0` switches it off. */
  readonly ROOMS?: DurableObjectNamespace<RoomFanout>;
  readonly OM_ROOMS?: string;
  readonly OM_ROOM_BELL_SECONDS?: string;
  /** `personal` selects the personal limits profile (smaller limits, usage counter, work held in steps from 80%, ADR-0356). Unset or `default`: the ordinary limits. */
  readonly OM_PROFILE?: string;
  /** Optional trusted issuer and byte-budget enforcement at the media plane. Never a public URL. */
  readonly MEDIA_TURN?: { fetch(request: Request): Promise<Response> };
  /** Group-call forwarding rooms (om.media.sfu.v1, ADR-0305), one object per room. Absent: the feature is neither advertised nor served. */
  readonly SFU?: DurableObjectNamespace<SfuRoom>;
  /** The owner's Cloudflare Realtime app (ADR-0304 rule 6). Both set: forwarding through Realtime is configured. The token is a Workers secret. */
  readonly OM_REALTIME_APP_ID?: string;
  /** The Realtime HTTPS API base, Cloudflare's documented `https://rtc.live.cloudflare.com/v1`. Set by the owner with the app. */
  readonly OM_REALTIME_API_BASE?: string;
  readonly OM_REALTIME_APP_TOKEN?: string;
  /** The owner's Cloudflare Realtime TURN key (ADR-0304 rule 6): its id, and the secret API token. Both set, with the API base and the usage meter: TURN leases come from Cloudflare. */
  readonly OM_REALTIME_TURN_KEY_ID?: string;
  readonly OM_REALTIME_TURN_KEY_TOKEN?: string;
  /** Tests only: a local stand-in for the Realtime HTTPS API. Unset in every release, where requests go to Cloudflare itself. Never a public URL. */
  readonly REALTIME_API?: { fetch(request: Request): Promise<Response> };
  /** Monthly media budget in GB (default 900, below the shared free 1,000 GB, ADR-0304 rule 3). Forwarding stops when it is spent. */
  readonly OM_MEDIA_BUDGET_GB?: string;
  /** Optional STUN addresses selected by this Home's owner. */
  readonly OM_MEDIA_STUN?: string;
  /** Positive integers overriding the usage ceilings of USAGE_CONFIG (requests per UTC day). */
  /** "0" switches the usage counter off (ADR-0356). */
  readonly OM_USAGE?: string;
  /** Requests each running copy counts before it sends them to the meter, 1 to 256 (default 16; usage-batch.ts). */
  readonly OM_USAGE_BATCH?: string;
  readonly OM_USAGE_CEILING_WORKER?: string;
  readonly OM_USAGE_CEILING_DO?: string;
  readonly OM_USAGE_CEILING_ROWS?: string;
  readonly OM_USAGE_CEILING_BYTES?: string;
  /** Rows an object writes before it reports to the meter (sql.ts); a whole number from 1, default 64. */
  readonly OM_USAGE_ROWS_BATCH?: string;
  /** Public name in ProviderCapabilities.provider_id (default "om-reference-home"). */
  readonly OM_PROVIDER_ID?: string;
  /** Free-plan guard: `1` declares that exhausting a limit is a hard stop (reported in quota details). */
  readonly OM_HARD_FREE_TIER?: string;
  /**
   * `0` turns the discovery document off (`GET /.well-known/om`, ADR-0290): addresses at this Home's own domain are then not
   * found, though a document on another domain may still name this Home as a directory. Anything else leaves it on.
   */
  readonly OM_DISCOVERY?: string;
  /** `0` turns the optional wake channel (om.relay.wake.v1) off: not advertised, not served. Anything else leaves it on. */
  readonly OM_WAKE?: string;
  /** `0` turns the blob spool off even where it is bound and admission is configured. */
  readonly OM_BLOB_SPOOL?: string;
  /** `0` turns the push wake off even where it is bound and admission is configured. */
  readonly OM_PUSH?: string;
  /** Extra places the Home may send a push to: exact origins (`https://up.example.org`, `http://127.0.0.1:4545`) or bare hosts, comma-separated. The default is the push services of the major browsers only. */
  readonly OM_PUSH_HOSTS?: string;
  /** The `sub` claim of the push signature. Default: this Home's own origin (no operator identity). */
  readonly OM_PUSH_SUBJECT?: string;
  /** Non-negative integers overriding the pacing of pushes per registration (seconds between pushes; pushes per UTC day). */
  readonly OM_PUSH_MIN_INTERVAL_SECONDS?: string;
  readonly OM_PUSH_PER_DAY?: string;
  /** Channel watch (ADR-0365 amendment): how often a watched page is looked at. Tests shorten it. */
  readonly OM_WATCH_INTERVAL_SECONDS?: string;
  /** Tests only: allows watching `http://127.0.0.1`. */
  readonly OM_WATCH_LOOPBACK?: string;
  /** `0` turns the RecoveryStore off even where it is bound and admission is configured. */
  readonly OM_RECOVERY_STORE?: string;
  /** Owner admission (om.admission.v1): comma-separated lowercase-hex `admissionHash` values. Public hashes, not secrets. When set, only a request carrying a matching admission secret may create resources. */
  readonly OM_ADMISSION?: string;
  /** The one admission hash (lowercase hex) whose holder may read and change the media setting past the free allowance. Needed only when `OM_ADMISSION` lists several hashes (call review C-3). */
  readonly OM_MEDIA_OWNER?: string;
  /** `1` (set by the per-user template): creation stays closed while no valid admission hash is configured, even if `OM_ADMISSION` is empty or missing. */
  readonly OM_ADMISSION_REQUIRED?: string;
}
