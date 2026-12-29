// SPDX-License-Identifier: MPL-2.0
// What the channel screens read and call (ADR-0365). States are codes, never text: the screens choose the words.
import type { ChannelPost } from "@om/core-wasm";

export type { ChannelPost };

/**
 * `beacon_old`: the Beacon cannot host or serve channels and needs an update. `held`: held for free use or too many reads, see
 * `retryAtMs`. `offline`: no answer. `not_found`: nothing at this link. `deleted`: it was there and is gone. `link_mismatch`: the Beacon
 * shows something else than what the link names, or changed what was already read. `not_allowed`: this device may not write to the
 * Beacon (a guest, or a Beacon it did not set up). `no_beacon`: no Beacon set up. `limit`: too many channels. `full`: the channel takes no more posts (Core's or the Beacon's size limit).
 * `too_long`, `invalid`: what was typed. `failed`: anything else.
 */
export type ChannelProblem =
  | "beacon_old" | "held" | "offline" | "not_found" | "deleted" | "link_mismatch"
  | "not_allowed" | "no_beacon" | "limit" | "full" | "too_long" | "invalid" | "failed";

export interface Channel {
  /** PublicationID, hex. */
  readonly id: string;
  readonly own: boolean;
  readonly name: string;
  readonly description: string;
  /** The ConversationID of its discussion group, hex, when the owner named one (ADR-0439). It says nothing about who may join. */
  readonly discussion?: string | undefined;
  /** To share. Empty while an own channel's Beacon is not yet known (just restored). */
  readonly link: string;
  /** Oldest first. A retracted post keeps its place with empty text. */
  readonly posts: readonly ChannelPost[];
  readonly unread: number;
  /** How many of `posts` were read: the first unread one is `posts[readCount]`. */
  readonly readCount: number;
  /** The last post not taken back, for the row in the chat list. */
  readonly lastPost?: ChannelPost | undefined;
  readonly problem?: ChannelProblem | undefined;
  /** When a `held` channel may be asked again. */
  readonly retryAtMs?: number | undefined;
  /** Own channel: something is signed and not yet on the Beacon. */
  readonly waiting: boolean;
  /** Own channel: deletion was asked for and the Beacon has not confirmed it. */
  readonly deleting: boolean;
}

export interface ChannelsSnapshot {
  /** False until the stored channels have been read. */
  readonly ready: boolean;
  /** Own and followed channels. */
  readonly channels: readonly Channel[];
}

/** `sent`: on the Beacon. `waiting`: signed and kept, sent again later. `refused`: nothing was signed. */
export type SendResult =
  | { readonly kind: "sent" }
  | { readonly kind: "waiting"; readonly problem: ChannelProblem }
  | { readonly kind: "refused"; readonly problem: ChannelProblem };

export type Created = { readonly id: string } | { readonly problem: ChannelProblem };
/** `channel.own` or an id already followed means: just open it. */
export type Preview = { readonly channel: Channel; readonly followed: boolean } | { readonly problem: ChannelProblem; readonly retryAtMs?: number | undefined };
export type Done = { readonly problem?: ChannelProblem | undefined };

export interface ChannelStore {
  readonly getSnapshot: () => ChannelsSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads what is stored, sends what is owed and checks followed channels that are due. Call when the app opens. */
  resume(): Promise<void>;
  /** Checks followed channels not checked for 15 minutes. Safe to call often while OM is on screen. */
  refreshDue(): Promise<void>;
  /** Whether a new channel can be offered: undefined, or why not (`beacon_old`: hide the button). */
  canCreate(): Promise<ChannelProblem | undefined>;
  create(name: string, description: string): Promise<Created>;
  post(id: string, text: string): Promise<SendResult>;
  edit(id: string, postId: string, text: string): Promise<SendResult>;
  retract(id: string, postId: string): Promise<SendResult>;
  /** Names an own channel's discussion group by its ConversationID, or none with null. Readers can read that ID. */
  setDiscussion(id: string, group: string | null): Promise<SendResult>;
  /** Removes an own channel from the Beacon and forgets its keys. */
  remove(id: string): Promise<Done>;
  /** What a link shows. Asks the link's Beacon, so call it only when the person opens the link. */
  preview(link: string): Promise<Preview>;
  follow(link: string): Promise<Done>;
  unfollow(id: string): Promise<void>;
  /** The person opened the channel: shows what is kept, then asks the Beacon (own channel: reads its logs back). */
  open(id: string): Promise<void>;
  markRead(id: string): Promise<void>;
}
