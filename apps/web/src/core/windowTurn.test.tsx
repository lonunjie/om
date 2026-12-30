// @vitest-environment jsdom
// Two windows of one browser: only one runs OM at a time (Core over one store twice loses messages). The browser's lock and channel are
// stood in for; everything else is real.
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appStrings as t } from "../copy/en";
import { appStopped, appStopping } from "./appStopped";
import { OneWindow } from "./OneWindow";
import { createWindowTurn, type ChannelLike, type LocksLike, type WindowTurn, type WindowTurnDeps } from "./windowTurn";

type Holder = { readonly end: (stolen: boolean) => void };
/** One browser: its lock, and a channel between its windows. */
function browser() {
  let holder: Holder | undefined;
  const channels = new Set<ChannelLike>();
  const locks = {
    request: (_name: string, o: { steal?: boolean; ifAvailable?: boolean }, cb: (lock: unknown) => Promise<void> | undefined): Promise<void> => {
      if (o.steal === true) { holder?.end(true); holder = undefined; }
      if (holder !== undefined) { void cb(null); return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        const h: Holder = { end: (stolen) => { if (holder === h) holder = undefined; if (stolen) reject(new Error("AbortError")); else resolve(); } };
        holder = h;
        void cb({})?.then(() => { h.end(false); });
      });
    },
  } as unknown as LocksLike;
  const channel = (): ChannelLike => {
    const c: ChannelLike = {
      onmessage: null,
      postMessage: (m) => { for (const x of channels) if (x !== c) queueMicrotask(() => { x.onmessage?.({ data: m }); }); },
      close: () => { channels.delete(c); },
    };
    channels.add(c);
    return c;
  };
  const open = (over: Partial<WindowTurnDeps> = {}) => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const win = new EventTarget();
    const turn = createWindowTurn({ locks, channel, page: page as never, win: win as never, busy: () => false, settled: () => Promise.resolve(), ...over });
    turns.push(turn);
    const show = (state: DocumentVisibilityState): void => { page.visibilityState = state; page.dispatchEvent(new Event("visibilitychange")); };
    return { turn, show, win };
  };
  return { open };
}
const turns: WindowTurn[] = [];
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); for (const x of turns.splice(0)) x.stop(); vi.useRealTimers(); });

describe("one window runs OM", () => {
  it("the window opened last has it, and going back to the first one brings it back", async () => {
    const b = browser();
    const first = b.open();
    await pass(10);
    expect(first.turn.state()).toBe("here");
    first.show("hidden");
    const second = b.open();
    await pass(500);
    expect([first.turn.state(), second.turn.state()]).toEqual(["elsewhere", "here"]);
    second.show("hidden");
    first.show("visible");
    await pass(500);
    expect([first.turn.state(), second.turn.state()]).toEqual(["here", "elsewhere"]);
  });

  it("does not take it back from the window it just gave way to, however the timing falls", async () => {
    const b = browser();
    const first = b.open();
    await pass(1990); // just before the first window next looks for a free lock
    const second = b.open();
    await pass(500);
    expect([first.turn.state(), second.turn.state()]).toEqual(["elsewhere", "here"]);
  });

  it("never runs in two windows at once: the next starts only after the last wrote everything", async () => {
    const b = browser();
    let done = (): void => undefined;
    const first = b.open({ settled: () => new Promise((r) => { done = r; }) });
    await pass(10);
    const second = b.open();
    await pass(6000);
    expect(first.turn.state()).toBe("elsewhere");
    expect(second.turn.state()).toBe("asking");
    done();
    await pass(500);
    expect(second.turn.state()).toBe("here");
  });

  it("a window in a call keeps it until the person insists", async () => {
    const b = browser();
    const first = b.open({ busy: () => true });
    await pass(10);
    const second = b.open();
    await pass(4000);
    expect([first.turn.state(), second.turn.state()]).toEqual(["here", "elsewhere"]);
    second.turn.take();
    await pass(500);
    expect([first.turn.state(), second.turn.state()]).toEqual(["elsewhere", "here"]);
  });

  it("a frozen window that does not answer loses it only to the person's press", async () => {
    const b = browser();
    const frozen = b.open({ channel: () => undefined });
    await pass(10);
    const second = b.open();
    await pass(6000);
    expect(second.turn.state()).toBe("elsewhere");
    second.turn.take();
    await pass(6000);
    expect([frozen.turn.state(), second.turn.state()]).toEqual(["elsewhere", "here"]);
  });

  it("closing the other window is enough", async () => {
    const b = browser();
    const first = b.open({ busy: () => true });
    await pass(10);
    const second = b.open();
    await pass(4000);
    expect(second.turn.state()).toBe("elsewhere");
    first.turn.stop();
    await pass(2500);
    expect(second.turn.state()).toBe("here");
  });

  it("a window opened in the background waits until it is looked at", async () => {
    const b = browser();
    const first = b.open();
    await pass(10);
    const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });
    const second = b.open({ page: page as never });
    await pass(6000);
    expect([first.turn.state(), second.turn.state()]).toEqual(["here", "elsewhere"]);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await pass(500);
    expect([first.turn.state(), second.turn.state()]).toEqual(["elsewhere", "here"]);
  });

  it("without locks in the browser every window runs, as before", () => {
    expect(browser().open({ locks: undefined }).turn.state()).toBe("here");
  });
});

describe("the app and its turn", () => {
  it("is taken away and has written everything before another window starts, and comes back on the press", async () => {
    const b = browser();
    let wrote = (): void => undefined;
    const App = () => { useEffect(() => () => { appStopping(new Promise<void>((r) => { wrote = r; })); }, []); return <p>the app</p>; };
    const mine = b.open({ settled: appStopped });
    render(<OneWindow turn={mine.turn}><App /></OneWindow>);
    await pass(10);
    expect(screen.getByText("the app")).toBeTruthy();
    const other = b.open();
    await pass(1000);
    expect(screen.queryByText("the app")).toBeNull();
    expect(screen.getByRole("heading", { name: t.otherWindow.heading })).toBeTruthy();
    expect(other.turn.state()).toBe("asking");
    wrote();
    await pass(500);
    expect(other.turn.state()).toBe("here");
    act(() => { screen.getByRole("button", { name: t.otherWindow.here }).click(); });
    await pass(500);
    expect(screen.getByText("the app")).toBeTruthy();
    expect(other.turn.state()).toBe("elsewhere");
  });
});
