// SPDX-License-Identifier: MPL-2.0
// `channel_do` (ADR-0365), crates/om-wasm/src/channels.rs. Bytes are hex; `channel` is the PublicationID. A reply that carries a
// `commit` is made durable by the runtime (`channels.do`) before the caller sees it, so nothing is uploaded before it is stored.

export type ChannelOp =
  | { readonly kind: "create"; readonly name: string; readonly description?: string }
  | { readonly kind: "list" }
  | { readonly kind: "owned" | "rotate" | "uploaded" | "delete" | "view" | "close" | "posting" | "renew"; readonly channel: string }
  /** ADR-0444: list someone's key so they can post from their Beacon; the channel is open. */
  | { readonly kind: "add_poster"; readonly channel: string; readonly keyRef: string; readonly location: string; readonly label?: string; readonly name?: string }
  | { readonly kind: "remove_poster"; readonly channel: string; readonly keyRef: string }
  /** ADR-0365 amendment: a follower's name, sealed to the open channel's owner, and the owner's reading of those. */
  | { readonly kind: "publish_follower_key"; readonly channel: string }
  | { readonly kind: "seal_follower"; readonly channel: string; readonly follower: string; readonly name: string }
  | { readonly kind: "follower_names"; readonly channel: string; readonly named: readonly (readonly [string, string])[] }
  /** Makes this device's key for posting in someone else's open channel. */
  | { readonly kind: "join"; readonly channel: string; readonly channelBeacon: string; readonly ownBeacon: string }
  /** `photos`: the `ref`s of photos already stored on the Beacon the post goes to (ADR-0452). */
  | { readonly kind: "post"; readonly channel: string; readonly text: string; readonly photos?: readonly string[] }
  | { readonly kind: "discuss"; readonly channel: string; readonly discussion: string | null }
  | { readonly kind: "edit"; readonly channel: string; readonly postId: string; readonly text: string; readonly photos?: readonly string[] }
  /** Encrypts a photo to be stored; `seed` is 64 fresh random bytes. */
  | { readonly kind: "seal_photo"; readonly seed: string; readonly data: string; readonly mediaType: string; readonly width: number; readonly height: number }
  | { readonly kind: "open_photo"; readonly photo: string; readonly data: string }
  | { readonly kind: "retract"; readonly channel: string; readonly postId: string }
  | { readonly kind: "sync"; readonly channel: string; readonly control: readonly string[] }
  | { readonly kind: "open"; readonly channel: string; readonly pin: string; readonly control: readonly string[] }
  | { readonly kind: "accept"; readonly channel: string; readonly control?: readonly string[]; readonly segment?: { readonly publicKey: string; readonly events: readonly string[] } };

/** A channel this profile writes. No signing key; `publishCap` goes to the channel's Beacon only. */
export interface OwnedChannel {
  readonly channel: string;
  readonly name: string;
  readonly description: string;
  /** The ConversationID of the channel's discussion group (ADR-0439), or null. */
  readonly discussion: string | null;
  readonly pin: string;
  readonly control: readonly string[];
  /** The current segment's public key, the first entry of its log. */
  readonly publicKey: string;
  readonly publishCap: string;
  /** The signed event whose upload is not yet confirmed. */
  readonly pending: string | null;
  /** False after a reopen or a restore, until `sync`. */
  readonly tipKnown: boolean;
  readonly keyLost: boolean;
  readonly needsRotation: boolean;
  readonly segmentEvents: number;
  /** False for a channel made before followers could show names, until `publish_follower_key`. */
  readonly followerKey?: boolean;
  /** Others who may post (ADR-0444), with the names the owner gave them. */
  readonly posters: readonly { readonly keyRef: string; readonly location: string | null; readonly label: string; readonly name?: string | null }[];
}

/** A channel this profile posts in and does not own (ADR-0444). No signing key; `publishCap` goes to `ownBeacon` only. */
export interface PostingChannel {
  readonly channel: string;
  readonly pin: string;
  readonly keyRef: string;
  readonly publicKey: string;
  readonly publishCap: string;
  readonly channelBeacon: string;
  readonly ownBeacon: string;
  readonly pending: string | null;
  readonly tipKnown: boolean;
  /** Null until the channel is open. */
  readonly status: "waiting" | "listed" | "full" | "removed" | null;
}

/** A post's photo: `log` names it on the Beacon the post came from (ADR-0452). */
export interface ChannelPhoto {
  readonly ref: string;
  readonly log: string;
  readonly mediaType: string;
  /** Plaintext bytes. */
  readonly size: number;
  readonly width: number;
  readonly height: number;
}

export interface ChannelPost {
  readonly postId: string;
  readonly timeMs: number;
  readonly edited: boolean;
  /** Taken back by the channel; `text` is empty. */
  readonly retracted: boolean;
  readonly text: string;
  readonly photos?: readonly ChannelPhoto[];
  /** The poster's key reference; null for the owner's posts. */
  readonly writer: string | null;
  /** The name the poster asked readers to see, or null. */
  readonly name?: string | null;
}

export interface ChannelView {
  readonly name: string;
  readonly description: string;
  readonly discussion: string | null;
  /** Key references, one per segment, oldest first; the last is the current one. */
  readonly segments: readonly string[];
  readonly posts: readonly ChannelPost[];
  /** Keys that are not the owner's: where each one's log is served, and whether it may still post. */
  readonly writers: readonly { readonly keyRef: string; readonly location: string | null; readonly current: boolean }[];
  readonly ignored?: number;
}

export interface ChannelRefused { readonly refused: string }

export interface ChannelReplies {
  seal_photo: { readonly photo: ChannelPhoto; readonly data: string };
  open_photo: { readonly data: string };
  create: OwnedChannel;
  list: { readonly channels: readonly OwnedChannel[]; readonly writing: readonly PostingChannel[] };
  owned: OwnedChannel;
  post: (OwnedChannel | PostingChannel) & { readonly postId: string; readonly event: string };
  edit: (OwnedChannel | PostingChannel) & { readonly postId: string; readonly event: string };
  retract: (OwnedChannel | PostingChannel) & { readonly postId: string; readonly event: string };
  add_poster: OwnedChannel;
  remove_poster: OwnedChannel;
  join: PostingChannel;
  posting: PostingChannel;
  renew: PostingChannel;
  rotate: OwnedChannel;
  uploaded: OwnedChannel | PostingChannel;
  discuss: OwnedChannel;
  publish_follower_key: OwnedChannel;
  /** Null when the owner has published no key yet. */
  seal_follower: { readonly sealed: string | null };
  follower_names: { readonly names: readonly (string | null)[] };
  sync: OwnedChannel | PostingChannel;
  delete: { readonly done: boolean };
  open: ChannelView;
  accept: ChannelView;
  view: ChannelView;
  close: { readonly done: boolean };
}
export type ChannelReply<O extends ChannelOp> = ChannelReplies[O["kind"]] | ChannelRefused;
