// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AlertsServices } from "@om/ui";
import { ChannelSetting } from "../channels/choices";
import { alertsAskCopy as c, channelsCopy } from "../copy/en";
import { browserAlerts } from "./alertsHost";
import { ASK_AGAIN_MS, AlertsAsk, MAX_ASKS, mayAsk } from "./AlertsAsk";

afterEach(cleanup);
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

describe("a guest in a browser (ADR-0354, no push)", () => {
  beforeEach(() => { globalThis.localStorage.setItem("om.guest-v1", JSON.stringify({ beacon: "https://b.example", since: 0, name: "Bo" })); });

  it("is told to finish setting up wherever notifications would be turned on", async () => {
    const alerts = browserAlerts(null, () => 1);
    expect(await alerts?.availability()).toBe("unfinished");
    expect(await alerts?.enable({ confirmedMaximum: false })).toBe("unavailable");
    render(<><ChannelSetting name="followAlerts" onChanged={() => undefined} /><ChannelSetting name="ownAlerts" onChanged={() => undefined} /></>);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByText(channelsCopy.alerts.unfinished)).toHaveLength(2);
  });

  it("is not asked, and can still be asked after setup", async () => {
    render(<AlertsAsk alerts={{ ...services([]), availability: () => Promise.resolve("unfinished") }} ready />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", { name: c.yes })).toBeNull();
    expect(globalThis.localStorage.length).toBe(1);
  });
});
