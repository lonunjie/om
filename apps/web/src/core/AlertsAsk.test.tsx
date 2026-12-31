// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushClient } from "@om/provider-http";
import type { AlertsServices } from "@om/ui";
import { ChannelSetting } from "../channels/choices";
import { alertsAskCopy as c, channelsCopy } from "../copy/en";
import { browserAlerts } from "./alertsHost";
import { ASK_AGAIN_MS, AlertsAsk, MAX_ASKS, mayAsk } from "./AlertsAsk";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => { globalThis.localStorage.clear(); });

const services = (calls: string[]): AlertsServices => ({
  availability: () => Promise.resolve("ready"),
  status: () => Promise.resolve({ on: false, permission: "default", maxOk: false }),
  enable: () => { calls.push("enable"); return Promise.resolve("enabled"); },
  disable: () => Promise.resolve(),
  refresh: () => Promise.resolve(),
});

describe("the early notifications ask", () => {
  it("waits until the person has a chat, then offers one big button that turns them on", async () => {
    const calls: string[] = [];
    const { rerender } = render(<AlertsAsk alerts={services(calls)} ready={false} />);
    expect(screen.queryByRole("button", { name: c.yes })).toBeNull();
    rerender(<AlertsAsk alerts={services(calls)} ready />);
    await userEvent.click(await screen.findByRole("button", { name: c.yes }));
    expect(calls).toEqual(["enable"]);
    await waitFor(() => { expect(screen.queryByRole("button", { name: c.yes })).toBeNull(); });
  });

  it("after Not now asks again a week later at the earliest, and stops after the third", async () => {
    let now = 1_000_000;
    render(<AlertsAsk alerts={services([])} ready now={() => now} />);
    await userEvent.click(await screen.findByRole("button", { name: c.no }));
    cleanup();
    now += ASK_AGAIN_MS - 1;
    render(<AlertsAsk alerts={services([])} ready now={() => now} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", { name: c.no })).toBeNull();
    expect(mayAsk({ asks: 1, last: 0, done: false }, ASK_AGAIN_MS)).toBe(true);
    expect(mayAsk({ asks: 1, last: 5, done: false }, ASK_AGAIN_MS)).toBe(false);
    expect(mayAsk({ asks: MAX_ASKS, last: 0, done: false }, ASK_AGAIN_MS * 10)).toBe(false);
    expect(mayAsk({ asks: 0, last: 0, done: true }, ASK_AGAIN_MS * 10)).toBe(false);
  });
});

describe("a guest in a browser (ADR-0354: message alerts only)", () => {
  beforeEach(() => { globalThis.localStorage.setItem("om.guest-v1", JSON.stringify({ beacon: "https://b.example", since: 0, name: "Bo" })); });

  /** A browser with Web Push, and the inviter's Beacon; `log` is all that Beacon is told. */
  const rig = (over: { guests?: boolean; reason?: "refused" | "unreachable"; iphone?: boolean } = {}) => {
    const log: string[] = [];
    const key = new Uint8Array(65).fill(4);
    let sub: unknown = null;
    vi.stubGlobal("PushManager", vi.fn());
    vi.stubGlobal("Notification", { permission: "granted", requestPermission: () => Promise.resolve("granted") });
    const pushManager = {
      getSubscription: () => Promise.resolve(sub),
      subscribe: () => Promise.resolve(sub = { endpoint: "https://web.push.apple.com/g", options: { applicationServerKey: key.buffer }, unsubscribe: () => { sub = null; return Promise.resolve(true); } }),
    };
    vi.stubGlobal("navigator", { userAgent: over.iphone === true ? "iPhone" : "test", platform: "", maxTouchPoints: 0, serviceWorker: { ready: Promise.resolve({ pushManager }) } });
    const push: PushClient = {
      supported: () => Promise.resolve(true), publicKey: () => Promise.resolve(key), pause: () => undefined, opened: () => undefined, quiet: () => Promise.resolve(),
      guestSupported: () => Promise.resolve(over.guests !== false),
      register: (e) => { log.push(`register ${e}`); return Promise.resolve(over.reason === undefined ? { registered: 1, failed: 0, reason: undefined } : { registered: 0, failed: 1, reason: over.reason }); },
      unregister: () => Promise.resolve(),
      watchSupported: () => Promise.resolve(true),
      watch: () => { log.push("watch"); return Promise.resolve(undefined); },
    };
    return { alerts: browserAlerts({ push }, () => 1) as AlertsServices, log };
  };
  const page = { base: "https://c.example", publication: "ab".repeat(32), log: "control", page: 0 } as const;

  it("starts off, can turn message alerts on, and never tells the inviter's Beacon about channels", async () => {
    const { alerts, log } = rig();
    expect(await alerts.availability()).toBe("ready");
    expect((await alerts.status()).on).toBe(false);
    await alerts.refresh({ maximum: false });
    expect(log).toEqual([]);
    expect(await alerts.enable({ confirmedMaximum: false })).toBe("enabled");
    expect(log).toEqual(["register https://web.push.apple.com/g"]);
    expect(await alerts.channels?.state()).toBe("none");
    expect(await alerts.channels?.set([page])).toBe(false);
    expect(log).toHaveLength(1);
    globalThis.localStorage.removeItem("om.guest-v1"); // setup finished, but the app has not connected to the new Beacon yet
    expect(await alerts.channels?.state()).toBe("none");
    expect(await alerts.channels?.set([page])).toBe(false);
    expect(log).toHaveLength(1);
    const own = rig(); // connected again: the person's own Beacon
    expect(await own.alerts.enable({ confirmedMaximum: false })).toBe("enabled");
    expect(await own.alerts.channels?.set([page])).toBe(true);
    expect(own.log.at(-1)).toBe("watch");
  });

  it("is told to finish setting up where the inviter's Beacon is older or the place has ended, and is never told of a Beacon", async () => {
    expect(await rig({ guests: false }).alerts.availability()).toBe("unfinished");
    expect(await rig({ reason: "refused" }).alerts.enable({ confirmedMaximum: false })).toBe("failed");
    expect(await rig({ reason: "unreachable" }).alerts.enable({ confirmedMaximum: false })).toBe("failed");
    globalThis.localStorage.setItem("om.guest-v1", JSON.stringify({ beacon: "https://b.example", since: 0, name: "Bo", closesAt: 5 }));
    const { alerts, log } = rig();
    expect(await alerts.availability()).toBe("unfinished");
    expect(await alerts.enable({ confirmedMaximum: false })).toBe("unavailable");
    expect(log).toEqual([]);
  });

  it("on an iPhone outside the Home Screen app gets none", async () => {
    const { alerts, log } = rig({ iphone: true });
    expect(await alerts.availability()).toBe("needs_install");
    expect(await alerts.enable({ confirmedMaximum: false })).toBe("unavailable");
    expect(log).toEqual([]);
  });

  it("is told to finish setting up first for channel alerts, and for all of them without Web Push there", async () => {
    vi.stubGlobal("PushManager", vi.fn());
    const alerts = browserAlerts(null, () => 1);
    expect(await alerts?.enable({ confirmedMaximum: false })).toBe("unavailable");
    render(<><ChannelSetting name="followAlerts" onChanged={() => undefined} /><ChannelSetting name="ownAlerts" onChanged={() => undefined} /></>);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByText(channelsCopy.alerts.unfinished)).toHaveLength(2);
  });

  it("is not asked where alerts cannot reach them, and can still be asked after setup", async () => {
    render(<AlertsAsk alerts={{ ...services([]), availability: () => Promise.resolve("unfinished") }} ready />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", { name: c.yes })).toBeNull();
    expect(globalThis.localStorage.length).toBe(1);
  });
});
