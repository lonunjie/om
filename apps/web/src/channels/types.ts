// SPDX-License-Identifier: MPL-2.0
// What the channel screens read and call (ADR-0365, ADR-0444). States are codes, never text: the screens choose the words.
import type { ChannelPost as CorePost } from "@om/core-wasm";
import type { PublicPhoto } from "@om/ui";

export type ChannelPost = CorePost & {
  /** This device wrote it, so it can be edited and taken back here. */
  readonly mine: boolean;
  /** Who wrote it, for a poster's post: the owner sees the name they gave, readers the name the poster asked to show. */
  readonly by?: string | undefined;
};

/** Where this device stands as a poster in a followed channel: asked and not yet let in, let in, key used up, or removed. */
export type PostingState = "waiting" | "listed" | "full" | "removed";

export interface Poster {
  readonly keyRef: string;
  /** The name the owner gave; may be empty. */
  readonly label: string;
  /** Their Beacon: keys that share one are one person's devices. */
  readonly beacon: string;
  /** The name readers see beside their posts, when they asked for one. */
  readonly name?: string | undefined;
}

/**
 * `beacon_old`: the Beacon cannot host or serve channels and needs an update. `held`: held for free use or too many reads, see
 * `retryAtMs`. `offline`: no answer. `not_found`: nothing at this link. `deleted`: it was there and is gone. `link_mismatch`: the Beacon
 * shows something else than what the link names, or changed what was already read. `not_allowed`: this device may not write to the
 * Beacon (a guest, or a Beacon it did not set up). `no_beacon`: no Beacon set up. `limit`: too many channels. `full`: the channel takes no more posts (Core's or the Beacon's size limit).
 * `too_long`, `invalid`: what was typed. `not_listed`: the owner has not let this device post. `not_yours`: the link asks to post in a
 * channel this device does not own. `posters_full`: 16 posters already. `cannot_add`: the key in the link cannot be listed.
 * `stopped`: this device took its posts off this Beacon, which cannot hold them for this channel again. `failed`: anything else.
 */
export type ChannelProblem =
  | "beacon_old" | "held" | "offline" | "not_found" | "deleted" | "link_mismatch"
  | "not_allowed" | "no_beacon" | "limit" | "full" | "too_long" | "invalid" | "failed"
  | "not_listed" | "not_yours" | "posters_full" | "cannot_add" | "stopped";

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
  /** Own channel: who else may post (ADR-0444). */
  readonly posters?: readonly Poster[] | undefined;
  /** Followed channel: this device's standing as a poster, once it has asked. */
  readonly posting?: PostingState | undefined;
  /** How many other Beacons serve posts here; reading the channel asks them too. */
  readonly posterServices?: number | undefined;
  /** This channel's own choice about alerts; undefined: the setting. */
  readonly alerts?: boolean | undefined;
  /** Followed channel: its own choice about showing the person's name; undefined: the setting. */
  readonly showName?: boolean | undefined;
  /** Own channel: about how many follow, with the names of those who show one. Undefined until the Beacon has said. */
  readonly followers?: { readonly count: number; readonly names: readonly string[] } | undefined;
}

/** Whether channel alerts can reach this device now: `off` while notifications are off, `none` where they cannot be offered; `unfinished` for a browser guest, who gets no closed-app alerts until setup is finished (ADR-0354). */
export type WatchState = "ready" | "off" | "none" | "unfinished";

/** `link`: what the person sends the owner to ask to post. */
export type Asked = { readonly link: string } | { readonly problem: ChannelProblem };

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

export type PhotoRead = { readonly bytes: Uint8Array; readonly mediaType: string } | { readonly problem: ChannelProblem };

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
  /** `photo`: already drawn again (`publicPhoto`); anyone with the link can see it (ADR-0452). */
  post(id: string, text: string, photo?: PublicPhoto): Promise<SendResult>;
  /** Fetches and opens one photo of a post, from the Beacon the post came from. */
  photo(id: string, postId: string, index: number): Promise<PhotoRead>;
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
  /** Makes (or gives again) this device's link asking to post in a followed channel. */
  requestPost(id: string, name?: string): Promise<Asked>;
  /** The owner lets the person of a request link post, under a name only the owner sees. */
  /** A poster takes their own posts off their Beacon. It cannot hold posts for this channel again. */
  stopServing(id: string): Promise<Done>;
  /** `showName`: publish the name the link carries. */
  addPoster(link: string, label: string, showName: boolean): Promise<Done>;
  removePoster(id: string, keyRef: string): Promise<Done>;
  /** The person opened the channel: shows what is kept, then asks the Beacon (own channel: reads its logs back). */
  open(id: string): Promise<void>;
  markRead(id: string): Promise<void>;
  /** This channel's own choice; null follows the setting again. */
  setAlerts(id: string, on: boolean | null): Promise<void>;
  setShowName(id: string, on: boolean | null): Promise<void>;
  /** A setting or the notifications switch changed: entries and watches are brought up to date. */
  prefsChanged(): Promise<void>;
  watchState(): Promise<WatchState>;
}
