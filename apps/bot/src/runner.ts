// SPDX-License-Identifier: MPL-2.0
// What the bot program does with its Home (ADR-0442): the protocol is Core's (`bot_do`), this only moves bytes. It reads
// the bot's mailboxes, saves what Core answered before it acknowledges anything, and deposits what Core sealed. A crash
// therefore repeats work, never loses it: a frame handled twice is refused by Core and a deposit repeated is dropped.
import { randomBytes } from "node:crypto";
import type { Inbound, NetCall, NetResult, PerformExtra, RoomRouteMint, RoomRouteOffer, WasmCore } from "@om/core-wasm";

/** The group profile a new group starts on (ADR-0306 rule 4). */
export const GROUP_PROFILE = 3;
/** Offers ending within this are not worth a route: Core takes only those that outlive half a route's life. */
const OFFER_SLACK_S = 16 * 86400;
/** Deposits kept while the Home or a member's Home cannot be reached. */
const MAX_QUEUED = 512;

export interface BotProvider {
  prepareRoomRoute(): RoomRouteMint;
  mintRoomRoute(plan: RoomRouteMint): Promise<RoomRouteOffer | undefined>;
  drain(mailbox: string, after: number, relayUri?: string): Promise<{ readonly items: readonly Inbound[]; readonly complete: boolean }>;
  perform(call: NetCall, extra?: PerformExtra): Promise<NetResult>;
}

export interface Frame {
  readonly device: string;
  readonly wrapper: string;
  readonly entry: { readonly relayUri: string; readonly capability: string };
}

/** Everything the program keeps between runs; `bot` holds the bot's keys, so only its owner may read the file. */
export interface Saved {
  bot: string;
  cursors: Record<string, number>;
  queued: Frame[];
  offers: RoomRouteOffer[];
}

export type Heard =
  | { readonly kind: "joined"; readonly conversationId: string; readonly name: string }
  | { readonly kind: "message"; readonly conversationId: string; readonly id: string; readonly account: string; readonly text: string; readonly atMs: number }
  | { readonly kind: "removed"; readonly conversationId: string };

export interface About {
  readonly serviceId: string;
  readonly endpointId: string;
  readonly endpointKey: string;
  readonly groups: readonly { readonly conversationId: string; readonly name: string }[];
  readonly mailboxes: readonly { readonly mailbox: string; readonly relayUri: string }[];
}

interface Answer {
  readonly refused?: string;
  readonly state?: string;
  readonly offers?: RoomRouteOffer[];
  readonly heard?: Heard[];
  readonly out?: Frame[];
  readonly pieces?: { readonly locations: string[]; readonly readCap: string; readonly digest: string; readonly length: number }[];
  readonly keyPackage?: string;
  readonly route?: string;
  readonly id?: string;
  readonly link?: string;
  readonly blobId?: string;
  readonly key?: string;
  readonly digest?: string;
  readonly size?: number;
  readonly ciphertext?: string;
}

export interface BotDeps {
  readonly core: Pick<WasmCore, "call">;
  readonly provider: BotProvider;
  /** Writes the whole of `saved` durably. */
  readonly save: (saved: Saved) => Promise<void>;
  readonly now?: () => number;
}

export class BotRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** A field Core answers with for this op; without it the answer is not usable. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new BotRefused("core_answer");
  return value;
}

export class BotRunner {
  private constructor(
    private readonly deps: BotDeps,
    readonly saved: Saved,
  ) {}

  /** A new bot for the service `serviceId`, saved before it is returned. */
  static async create(deps: BotDeps, serviceId: string): Promise<BotRunner> {
    const runner = new BotRunner(deps, { bot: "", cursors: {}, queued: [], offers: [] });
    const made = runner.core(null, { kind: "new", serviceId });
    runner.take(made);
    await deps.save(runner.saved);
    return runner;
  }

  static open(deps: BotDeps, saved: Saved): BotRunner {
    return new BotRunner(deps, saved);
  }

  about(): About {
    return this.core(this.saved.bot, { kind: "about" }) as unknown as About;
  }

  /** What a member needs to add this bot to one group. */
  async offer(profile = GROUP_PROFILE): Promise<{ keyPackage: string; route: string }> {
    await this.stock(1);
    const answer = this.core(this.saved.bot, { kind: "offer", profile });
    this.take(answer);
    await this.deps.save(this.saved);
    return { keyPackage: must(answer.keyPackage), route: must(answer.route) };
  }

  /**
   * The link a member adds this bot with (ADR-0443): a card named `name`, sealed and put in the Beacon's file store, good
   * for one group and seven days. Only the link opens it.
   */
  async card(name: string, profile = GROUP_PROFILE): Promise<string> {
    await this.stock(1);
    const made = this.core(this.saved.bot, { kind: "card", profile, name });
    this.take(made);
    await this.deps.save(this.saved);
    const { blobId, key, digest, size, ciphertext } = made;
    if (blobId === undefined || key === undefined || digest === undefined || size === undefined || ciphertext === undefined) throw new BotRefused("card_failed");
    const bytes = Buffer.from(ciphertext, "hex");
    const stored = await this.deps.provider.perform(
      { call: "put_blob", blobId, ownerCap: randomBytes(32).toString("hex"), requestId: randomBytes(16).toString("hex"), digest, length: bytes.length },
      { ciphertext: new Uint8Array(bytes) },
    );
    if (stored.result !== "bytes") throw new BotRefused(stored.result === "err" ? `card_not_stored_${stored.error.kind}` : "card_not_stored");
    return must(this.core(this.saved.bot, { kind: "card_link", blobId, key, size, receipt: stored.bytes }).link);
  }

  /** Read every mailbox once and answer what was heard. */
  async poll(): Promise<readonly Heard[]> {
    const heard: Heard[] = [];
    for (const { mailbox, relayUri } of this.about().mailboxes) {
      const { items } = await this.deps.provider.drain(mailbox, this.saved.cursors[mailbox] ?? 0, relayUri);
      for (const item of [...items].sort((a, b) => a.seq - b.seq)) {
        if (item.seq <= (this.saved.cursors[mailbox] ?? 0)) continue;
        const answer = await this.receive(item.bytes);
        if (answer === "later") break; // a blob could not be fetched now: keep this frame and what follows
        this.saved.cursors[mailbox] = item.seq;
        heard.push(...(answer.heard ?? []));
        this.queue(answer.out ?? []);
        await this.deps.save(this.saved);
        await this.deps.provider.perform({ call: "ack", mailbox, seq: item.seq, kind: "relay", relayUri });
      }
    }
    await this.flush();
    return heard;
  }

  /** Write `text` to a group; answers the message's id. */
  async send(conversationId: string, text: string): Promise<string> {
    const answer = this.core(this.saved.bot, { kind: "send", conversationId, text });
    this.take(answer);
    this.queue(answer.out ?? []);
    await this.deps.save(this.saved);
    await this.flush();
    return must(answer.id);
  }

  /** Renew routes near their end; `announce` also says where the bot is (on start). */
  async renew(announce: boolean): Promise<void> {
    await this.stock(this.about().groups.length);
    const answer = this.core(this.saved.bot, { kind: "renew", announce });
    this.take(answer);
    this.queue(answer.out ?? []);
    await this.deps.save(this.saved);
    await this.flush();
  }

  /** Deposit what is waiting. A frame the Home cannot take now stays; one it refuses is dropped. */
  async flush(): Promise<void> {
    const waiting = [...this.saved.queued];
    if (waiting.length === 0) return;
    const kept: Frame[] = [];
    for (const frame of waiting) {
      const result = await this.deps.provider
        .perform({ call: "deposit", mailbox: frame.entry.capability, relayUri: frame.entry.relayUri, bytes: frame.wrapper })
        .catch(() => undefined);
      if (result === undefined || (result.result === "err" && (result.error.kind === "unavailable" || result.error.kind === "timeout"))) kept.push(frame);
    }
    this.saved.queued = [...kept, ...this.saved.queued.slice(waiting.length)];
    await this.deps.save(this.saved);
  }

  private queue(frames: readonly Frame[]): void {
    // The oldest give way: a member who was away that long gets the newest.
    this.saved.queued = [...this.saved.queued, ...frames].slice(-MAX_QUEUED);
  }

  private async receive(wrapper: string): Promise<Answer | "later"> {
    let answer = this.core(this.saved.bot, { kind: "receive", wrapper }, true);
    if (answer.refused === "large_frame_fetch") {
      const blobs: string[] = [];
      for (const piece of this.core(this.saved.bot, { kind: "large_ref", wrapper }).pieces ?? []) {
        const got = await this.deps.provider.perform({ call: "get_blob", ...piece }).catch(() => undefined);
        if (got?.result !== "bytes") return "later";
        blobs.push(got.bytes);
      }
      answer = this.core(this.saved.bot, { kind: "receive", wrapper, blobs }, true);
    }
    // A refused frame changed nothing and would be refused again.
    if (answer.refused === undefined) this.take(answer);
    return answer;
  }

  private core(state: string | null, op: Readonly<Record<string, unknown>>, mayRefuse = false): Answer {
    const answer = this.deps.core.call({ cmd: "bot_do", state, nowMs: this.now(), offers: this.saved.offers, op }) as Answer;
    if (answer.refused !== undefined && !mayRefuse) throw new BotRefused(answer.refused);
    return answer;
  }

  private take(answer: Answer): void {
    if (answer.state !== undefined) this.saved.bot = answer.state;
    if (answer.offers !== undefined) this.saved.offers = answer.offers;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private async stock(wanted: number): Promise<void> {
    const soonest = Math.floor(this.now() / 1000) + OFFER_SLACK_S;
    this.saved.offers = this.saved.offers.filter((o) => o.expiresAt > soonest);
    while (this.saved.offers.length < wanted) {
      const offer = await this.deps.provider.mintRoomRoute(this.deps.provider.prepareRoomRoute());
      if (offer === undefined) throw new BotRefused("no_route_offer");
      this.saved.offers.push(offer);
    }
  }
}
