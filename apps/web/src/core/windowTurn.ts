// SPDX-License-Identifier: MPL-2.0
// One window of this browser runs OM at a time. Core keeps its sessions in memory and writes them to the one store this browser has:
// two windows running it over the same store overwrite each other, and messages are lost on both sides (a message shown as sent that
// never arrives, a received one that is gone after a reload). So the window that runs OM holds a lock. A window that comes on screen
// asks for it; the other saves what it has, stops and lets go. Nothing here leaves the browser.
export const WINDOW_LOCK = "om-window";

/** "here": this window runs OM. "asking": it wants to. "elsewhere": another window does. */
export type WindowTurnState = "asking" | "here" | "elsewhere";

export interface WindowTurn {
  readonly state: () => WindowTurnState;
  readonly subscribe: (listener: () => void) => () => void;
  /** The person asks for OM in this window: the other one gives way even in the middle of something, or loses it if it does not answer. */
  readonly take: () => void;
  readonly stop: () => void;
}

export interface ChannelLike { postMessage(message: unknown): void; onmessage: ((e: { readonly data: unknown }) => void) | null; close(): void }
export type LocksLike = Pick<LockManager, "request">;

export interface WindowTurnDeps {
  /** `undefined` where the browser has none: every window then runs OM, as before. */
  readonly locks: LocksLike | undefined;
  readonly channel: () => ChannelLike | undefined;
  readonly page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  /** A call or something not saved yet: another window has to wait, unless the person insists there. */
  readonly busy: () => boolean;
  /** After the state left "here": resolves when the app has been taken away and has written everything. */
  readonly settled: () => Promise<void>;
  /** How long an unanswered question waits, how long one that was answered "coming" does, and how long a busy window is given. */
  readonly answerMs?: number;
  readonly comingMs?: number;
  readonly calmMs?: number;
}

type Word = { readonly t: "ask"; readonly from: string; readonly insist: boolean } | { readonly t: "coming" | "kept"; readonly to: string };
const wordOf = (data: unknown): Word | null => {
  if (typeof data !== "object" || data === null) return null;
  const w = data as { t?: unknown; from?: unknown; to?: unknown; insist?: unknown };
  if (w.t === "ask" && typeof w.from === "string") return { t: "ask", from: w.from, insist: w.insist === true };
  if ((w.t === "coming" || w.t === "kept") && typeof w.to === "string") return { t: w.t, to: w.to };
  return null;
};
const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const RETRY_MS = 150;
const LOOK_MS = 2000;

export function createWindowTurn(deps: WindowTurnDeps): WindowTurn {
  const { locks, page, win } = deps;
  const answerMs = deps.answerMs ?? 4000;
  const comingMs = deps.comingMs ?? 15_000;
  const calmMs = deps.calmMs ?? 2000;
  const me = crypto.randomUUID();
  const listeners = new Set<() => void>();
  const channel = locks === undefined ? undefined : deps.channel();
  let state: WindowTurnState = locks === undefined ? "here" : "asking";
  let release: (() => void) | undefined;
  let stopped = false;
  let round = 0;
  let answer: "coming" | "kept" | undefined;
  let giving = false;
  let gaveAt = -Infinity;

  const set = (next: WindowTurnState): void => {
    if (next === state) return;
    state = next;
    for (const l of [...listeners]) l();
  };
  const visible = (): boolean => page.visibilityState !== "hidden";
  const say = (w: Word): void => { try { channel?.postMessage(w); } catch { /* the channel is closed */ } };

  /** Takes the lock if it is free (or takes it away), and keeps it until `release`. Resolves with whether this window now has it. */
  const grab = (steal = false): Promise<boolean> => new Promise((resolve) => {
    if (locks === undefined || stopped) { resolve(false); return; }
    if (release !== undefined) { resolve(true); return; }
    let mine: (() => void) | undefined;
    const lost = (): void => {
      // Another window took it away: what runs here must stop at once.
      if (mine !== undefined && release === mine) { release = undefined; set("elsewhere"); }
      resolve(false);
    };
    try {
      locks.request(WINDOW_LOCK, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
        if (lock === null || stopped) { resolve(false); return undefined; }
        return new Promise<void>((done) => { mine = done; release = done; set("here"); resolve(true); });
      }).then(lost, lost);
    } catch {
      set("here"); // this page may not use locks: it runs as it did before there were any
      resolve(true);
    }
  });
  const letGo = (): void => { const done = release; release = undefined; done?.(); };

  const ask = async (insist: boolean): Promise<void> => {
    const mine = ++round;
    const over = (): boolean => stopped || mine !== round;
    if (state === "here") return;
    set("asking");
    if (await grab()) return;
    answer = undefined;
    say({ t: "ask", from: me, insist });
    const start = Date.now();
    let asked = start;
    const heard = (): "coming" | "kept" | undefined => answer; // read afresh: it changes while this waits
    while (!over()) {
      if (heard() === "kept") break;
      if (Date.now() - start > (heard() === "coming" ? comingMs : answerMs)) break;
      await pause(RETRY_MS);
      if (over() || await grab()) return;
      // Asked again now and then: the other window may still have been starting.
      if (heard() === undefined && Date.now() - asked > 1000) { asked = Date.now(); say({ t: "ask", from: me, insist }); }
    }
    if (over()) return;
    // The other window is frozen or gone wrong: only the person's own press takes OM from it.
    if (insist && heard() !== "kept" && await grab(true)) return;
    set("elsewhere");
  };

  const give = async (to: string, insist: boolean): Promise<void> => {
    if (state !== "here" || release === undefined || giving) return;
    giving = true;
    try {
      const until = Date.now() + calmMs;
      while (!insist && deps.busy()) {
        if (Date.now() > until) { say({ t: "kept", to }); return; }
        await pause(RETRY_MS);
      }
      say({ t: "coming", to });
      set("elsewhere");
      await deps.settled().catch(() => undefined);
      gaveAt = Date.now();
      letGo();
    } finally { giving = false; }
  };

  if (channel !== undefined) {
    channel.onmessage = (e) => {
      const w = wordOf(e.data);
      if (w === null) return;
      if (w.t === "ask") { if (w.from !== me) void give(w.from, w.insist); } else if (w.to === me) answer = w.t;
    };
  }
  const shown = (): void => { if (visible() && state === "elsewhere") void ask(false); };
  // A page the browser keeps for the Back button must not hold on to OM, and starts afresh if it comes back.
  const hide = (e: Event): void => { if ((e as PageTransitionEvent).persisted && release !== undefined) { set("elsewhere"); letGo(); } };
  let look: ReturnType<typeof setInterval> | undefined;
  if (locks !== undefined) {
    page.addEventListener("visibilitychange", shown);
    win.addEventListener("pagehide", hide);
    win.addEventListener("pageshow", shown);
    // The other window may simply be closed: this one carries on by itself.
    // Not just after giving way: the lock is free for a moment before the window that asked takes it, and grabbing it back then
    // would leave the person's new window saying OM is elsewhere.
    look = setInterval(() => { if (state === "elsewhere" && visible() && !giving && Date.now() - gaveAt > answerMs) void grab(); }, LOOK_MS);
    if (visible()) void ask(false); else void grab().then((ok) => { if (!ok && !stopped && state === "asking") { set("elsewhere"); shown(); } });
  }

  return {
    state: () => state,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    take: () => { void ask(true); },
    stop: () => {
      stopped = true;
      clearInterval(look);
      page.removeEventListener("visibilitychange", shown);
      win.removeEventListener("pagehide", hide);
      win.removeEventListener("pageshow", shown);
      listeners.clear();
      try { channel?.close(); } catch { /* already closed */ }
      letGo();
    },
  };
}
