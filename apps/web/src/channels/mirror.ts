// SPDX-License-Identifier: MPL-2.0
// Fetching a channel's logs from its Beacon into Core's verified view. Pages already kept are asked for with their ETag, finished pages
// not at all, and nothing is kept before Core accepted it.
import { PUBLICATION_PAGE_MAX_BYTES, decodePublicationPage, toBase64Url } from "@om/home-wire";
import type { PublicationClient, PublicationFailure } from "@om/provider-http";
import { fromHex, toHex, type ChannelOp, type ChannelReply, type ChannelView } from "@om/core-wasm";
import type { ChannelStorage } from "./storage";
import type { ChannelProblem } from "./types";

export type ChannelCore = <O extends ChannelOp>(op: O) => Promise<ChannelReply<O>>;

/** Below this a page cannot have been followed by another: our entries (a post, a control state) are far smaller than the rest. */
const NEXT_PAGE_POSSIBLE_OVER = PUBLICATION_PAGE_MAX_BYTES / 2;
const EVENTS_PER_CALL = 200;
/** No log of a channel outgrows 16 MiB (a segment is at most 500 events); someone else's Beacon is not read past that. */
const MAX_LOG_PAGES = 256;

export class ChannelError extends Error {
  constructor(readonly problem: ChannelProblem, readonly retryAfterSeconds?: number) { super(problem); }
}

export function problemOf(f: PublicationFailure): ChannelProblem {
  if (f.kind !== "home") return "offline";
  if (f.name === "quota" && f.quotaClass === 4) return "full";
  switch (f.name) {
    case "quota": case "rate_limited": return "held";
    case "revoked": return "deleted";
    case "unauthorized": case "admission_denied": return "not_allowed";
    case "not_found": return "not_found";
    default: return "failed";
  }
}

export const failureError = (f: PublicationFailure): ChannelError =>
  new ChannelError(problemOf(f), f.kind === "home" ? f.retryAfterSeconds : undefined);

/** A Core refusal as a state. */
export function refusalProblem(reason: string): ChannelProblem {
  switch (reason) {
    case "pin_mismatch": case "bad_signature": case "refused": return "link_mismatch";
    case "full": case "limit": case "too_long": return reason;
    case "malformed": return "invalid";
    default: return "failed";
  }
}

/** Throws the refusal as a `ChannelError`, otherwise returns the reply. */
export function accepted<T extends object>(r: T | { readonly refused: string }): T {
  if ("refused" in r) throw new ChannelError(refusalProblem(r.refused));
  return r;
}

interface Fetched { readonly pages: readonly Uint8Array[]; readonly changed: readonly number[] }

export interface Loaded {
  readonly view: ChannelView;
  /** The control log, as `open` and `sync` take it. */
  readonly control: readonly string[];
}

export interface Source {
  readonly id: string;
  readonly pin: string;
  /** Absent: show only what is kept on this device. */
  readonly client?: PublicationClient | undefined;
  /** Where verified pages are kept; absent for a preview, which keeps nothing. */
  readonly storage?: ChannelStorage | undefined;
  /** A client for a poster's Beacon (ADR-0444). Absent, or answering undefined: only what is kept of that log is shown. */
  readonly peer?: ((location: string) => Promise<PublicationClient | undefined>) | undefined;
  /** A poster's Beacon did not answer as it should. The channel is shown without what could not be read. */
  readonly peerFailed?: ((location: string, error: unknown) => Promise<void>) | undefined;
  /** The key this device signs with, which may have signed nothing yet: the owner's current one or a poster's own. */
  readonly publicKey?: string | undefined;
  /** The log of `publicKey` must be read, whoever's Beacon it is on: its next number is about to be used. */
  readonly ownLog?: boolean;
  /** Also ask whether a further page exists, even after a small one (the owner reading back). */
  readonly probe?: boolean;
}

/** The ETag the Home gives a page with these bytes (home-api.md section 9.2), so a kept page needs no stored tag. */
export const publicationEtag = async (page: Uint8Array): Promise<string> => toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", page.slice())));

const startsWith = (a: Uint8Array, prefix: Uint8Array): boolean => a.length >= prefix.length && prefix.every((b, i) => a[i] === b);
const sha256Hex = async (b: Uint8Array): Promise<string> => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b.slice())));

export interface Mirror {
  load(source: Source): Promise<Loaded>;
  isOpen(id: string): boolean;
  /** Adds what this device signed (control states, one event of the current segment) to its own view, opening it if needed. */
  show(own: { readonly channel: string; readonly pin: string; readonly control: readonly string[]; readonly publicKey: string }, event: string | null): Promise<ChannelView>;
  /** Adds one event this device signed with a poster's key to the view already loaded. */
  add(id: string, publicKey: string, event: string): Promise<ChannelView>;
  close(id: string): Promise<void>;
}

export function createMirror(core: ChannelCore): Mirror {
  /** Channels open in Core, with the number of control entries given to each; least recently used first. */
  const open = new Map<string, number>();
  /** Segments that are no longer current and were read to their end. */
  const finished = new Set<string>();
  const MAX_OPEN = 32;

  async function close(id: string): Promise<void> {
    open.delete(id);
    for (const k of [...finished]) if (k.startsWith(id)) finished.delete(k);
    await core({ kind: "close", channel: id });
  }

  /** `client` is the Beacon that holds this log; none: only what is kept is read. */
  async function fetchLog(s: Source, log: string, done: boolean, client: PublicationClient | undefined): Promise<Fetched | null> {
    const pages: Uint8Array[] = [];
    const changed: number[] = [];
    let cached = await s.storage?.page(s.id, log, 0);
    for (let n = 0; n < MAX_LOG_PAGES; n++) {
      const next = await s.storage?.page(s.id, log, n + 1);
      let page = cached;
      if (cached === undefined || next === undefined) {
        if (client === undefined || (done && cached !== undefined)) {
          if (cached === undefined) break;
          pages.push(cached);
          break;
        }
        const r = await client.readPage(fromHex(s.id), log === "control" ? log : fromHex(log), n, cached === undefined ? undefined : await publicationEtag(cached));
        if (!r.ok) {
          if (r.failure.kind === "home" && r.failure.name === "not_found" && cached === undefined) break;
          // A kept page that is gone: the channel was removed.
          if (r.failure.kind === "home" && r.failure.name === "not_found") throw new ChannelError("deleted");
          throw failureError(r.failure);
        }
        if (r.value.kind === "page") {
          if (cached !== undefined && !startsWith(r.value.bytes, cached)) throw new ChannelError("link_mismatch");
          page = r.value.bytes;
          changed.push(n);
        }
      }
      if (page === undefined) break;
      pages.push(page);
      if (next === undefined && s.probe !== true && page.length <= NEXT_PAGE_POSSIBLE_OVER) break;
      cached = next;
    }
    return pages.length === 0 ? null : { pages, changed };
  }

  const entriesOf = (pages: readonly Uint8Array[]): string[] => {
    try { return pages.flatMap((p) => decodePublicationPage(p).map(toHex)); } catch { throw new ChannelError("link_mismatch"); }
  };

  async function keep(s: Source, log: string, f: Fetched): Promise<void> {
    // In order: a page with a successor is taken to be finished, so it is whole before the successor is kept.
    for (const n of f.changed) await s.storage?.putPage(s.id, log, n, f.pages[n] as Uint8Array);
  }

  /** One key's log into the open view. `ref` names the key; `current`: it may still grow. */
  async function segment(s: Source, ref: string, current: boolean, fresh: boolean, client: PublicationClient | undefined, view: ChannelView): Promise<ChannelView> {
    const done = !current && finished.has(s.id + ref);
    if (done && !fresh) return view;
    const f = await fetchLog(s, ref, done, client);
    if (f === null) {
      // Nothing written with this key yet: the view is told so, and the next number is zero.
      if (current && s.publicKey !== undefined && (await sha256Hex(fromHex(s.publicKey))) === ref) {
        return accepted<ChannelView>(await core({ kind: "accept", channel: s.id, segment: { publicKey: s.publicKey, events: [] } }));
      }
      return view;
    }
    const all = entriesOf(f.pages);
    const publicKey = all[0];
    if (publicKey === undefined || (await sha256Hex(fromHex(publicKey))) !== ref) return view;
    // A view that is new takes everything; an open one only what changed, and events it has are ignored by Core.
    const events = fresh ? all.slice(1) : entriesOf(f.changed.map((n) => f.pages[n] as Uint8Array)).filter((e) => e !== publicKey);
    let next = view;
    for (let at = 0; at === 0 || at < events.length; at += EVENTS_PER_CALL) {
      next = accepted<ChannelView>(await core({ kind: "accept", channel: s.id, segment: { publicKey, events: events.slice(at, at + EVENTS_PER_CALL) } }));
    }
    await keep(s, ref, f);
    if (!current && client !== undefined && s.storage !== undefined) finished.add(s.id + ref);
    return next;
  }

  async function load(s: Source): Promise<Loaded> {
    const log = await fetchLog(s, "control", false, s.client);
    if (log === null) {
      // Nothing there: an older Beacon answers the same way, so ask what it can do.
      if (s.client !== undefined && (await s.client.supported()) === "no") throw new ChannelError("beacon_old");
      throw new ChannelError("not_found");
    }
    const control = entriesOf(log.pages);
    let view: ChannelView;
    let fresh = false;
    const given = open.get(s.id);
    if (given === undefined) {
      if (open.size >= MAX_OPEN) await close(open.keys().next().value as string);
      view = accepted<ChannelView>(await core({ kind: "open", channel: s.id, pin: s.pin, control }));
      fresh = true;
    } else {
      view = accepted<ChannelView>(await core({ kind: "accept", channel: s.id, control: control.slice(given) }));
    }
    open.delete(s.id);
    open.set(s.id, Math.max(given ?? 0, control.length));
    await keep(s, "control", log);

    const writers = new Map(view.writers.map((w) => [w.keyRef, w]));
    const mine = s.publicKey === undefined ? undefined : await sha256Hex(fromHex(s.publicKey));
    for (const [i, ref] of view.segments.entries()) {
      const poster = writers.get(ref);
      if (poster === undefined) {
        view = await segment(s, ref, i === view.segments.length - 1, fresh, s.client, view);
        continue;
      }
      // Removed before anything was read: nothing from this key is shown, so nothing is asked.
      if (poster.location === null) continue;
      const required = s.ownLog === true && ref === mine;
      try {
        const client = await s.peer?.(poster.location);
        // A held or unusable address: a log about to be written to is not guessed to be empty.
        if (required && client === undefined) throw new ChannelError("held");
        view = await segment(s, ref, poster.current, fresh, client, view);
      } catch (error) {
        if (required) throw error;
        // Their Beacon stops their posts only: what is kept of the log is still shown.
        await s.peerFailed?.(poster.location, error);
        try { view = await segment(s, ref, false, fresh, undefined, view); } catch { /* what is kept does not verify either */ }
      }
    }
    return { view, control };
  }

  return {
    async load(s) {
      try {
        return await load(s);
      } catch (e) {
        await close(s.id); // a view that may be half fed is built again next time
        throw e;
      }
    },
    isOpen: (id) => open.has(id),
    async show(own, event) {
      const id = own.channel;
      if (!open.has(id)) {
        accepted(await core({ kind: "open", channel: id, pin: own.pin, control: own.control }));
        open.set(id, own.control.length);
      }
      // Only the control states the view has not been given: an older one a second time is refused as a fork.
      const given = open.get(id) as number;
      const r = await core({ kind: "accept", channel: id, control: own.control.slice(given), ...(event === null ? {} : { segment: { publicKey: own.publicKey, events: [event] } }) });
      if ("refused" in r) await close(id);
      else open.set(id, Math.max(given, own.control.length));
      return accepted<ChannelView>(r);
    },
    async add(id, publicKey, event) {
      const r = await core({ kind: "accept", channel: id, segment: { publicKey, events: [event] } });
      if ("refused" in r) await close(id);
      return accepted<ChannelView>(r);
    },
    close,
  };
}
