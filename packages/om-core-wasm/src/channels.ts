// SPDX-License-Identifier: MPL-2.0
// `channel_do` (ADR-0365), crates/om-wasm/src/channels.rs. Bytes are hex; `channel` is the PublicationID. A reply that carries a
// `commit` is made durable by the runtime (`channels.do`) before the caller sees it, so nothing is uploaded before it is stored.

export type ChannelOp =
  | { readonly kind: "create"; readonly name: string; readonly description?: string }
  | { readonly kind: "list" }
  | { readonly kind: "owned" | "rotate" | "uploaded" | "delete" | "view" | "close"; readonly channel: string }
  | { readonly kind: "post"; readonly channel: string; readonly text: string }
  | { readonly kind: "discuss"; readonly channel: string; readonly discussion: string | null }
  | { readonly kind: "edit"; readonly channel: string; readonly postId: string; readonly text: string }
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
}

export interface ChannelPost {
  readonly postId: string;
  readonly timeMs: number;
  readonly edited: boolean;
  /** Taken back by the channel; `text` is empty. */
  readonly retracted: boolean;
  readonly text: string;
}

export interface ChannelView {
  readonly name: string;
  readonly description: string;
  readonly discussion: string | null;
  /** Key references, one per segment, oldest first; the last is the current one. */
  readonly segments: readonly string[];
  readonly posts: readonly ChannelPost[];
  readonly ignored?: number;
}

export interface ChannelRefused { readonly refused: string }

export interface ChannelReplies {
  create: OwnedChannel;
  list: { readonly channels: readonly OwnedChannel[] };
  owned: OwnedChannel;
  post: OwnedChannel & { readonly postId: string; readonly event: string };
  edit: OwnedChannel & { readonly postId: string; readonly event: string };
  retract: OwnedChannel & { readonly postId: string; readonly event: string };
  rotate: OwnedChannel;
  uploaded: OwnedChannel;
  discuss: OwnedChannel;
  sync: OwnedChannel;
  delete: { readonly done: boolean };
  open: ChannelView;
  accept: ChannelView;
  view: ChannelView;
  close: { readonly done: boolean };
}
export type ChannelReply<O extends ChannelOp> = ChannelReplies[O["kind"]] | ChannelRefused;
