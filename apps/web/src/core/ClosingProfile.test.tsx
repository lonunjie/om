// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closingCopy as c, leftBehindCopy as l } from "../copy/en";
import { ClosingProfile } from "./ClosingProfile";
import type { ClosePorts } from "./closeProfile";
import { LeftBehind } from "./LeftBehind";
import type { BeaconRemoval, BeaconUse, Leaving, LeftBehind as Left } from "./leaving";

afterEach(cleanup);
const DEVICES = { ended: 0, failed: 0, unread: false, unsure: 0 };

function close(net: { unsent: number; channelStays: boolean; unconnected?: number }) {
  const order: string[] = [];
  const ports: ClosePorts = {
    flush: () => { order.push("flush"); return Promise.resolve(); }, unsent: () => net.unsent, unconnected: () => Promise.resolve(net.unconnected ?? 0),
    channels: () => Promise.resolve(["one"]), removeChannel: (id) => { order.push(`channel ${id}`); return Promise.resolve(!net.channelStays); },
    endDevices: () => { order.push("devices"); return Promise.resolve(DEVICES); }, retireQueues: () => { order.push("queues"); return Promise.resolve(0); },
    wait: () => new Promise((r) => setTimeout(r, 0)),
  };
  const onReady = vi.fn(() => Promise.resolve());
  render(<ClosingProfile ports={ports} onReady={onReady} />);
  return { order, onReady };
}

describe("closing a profile", () => {
  it("tells people first, then clears the Beacon, then wipes", async () => {
    const { order, onReady } = close({ unsent: 0, channelStays: false });
    await waitFor(() => { expect(onReady).toHaveBeenCalledWith({ untold: false, channels: 0, mailboxes: 0, devices: DEVICES }); });
    expect(order).toEqual(["flush", "channel one", "devices", "queues"]);
  });

  it("says that somebody was not told when a chat's connection was not finished", async () => {
    const { onReady } = close({ unsent: 0, channelStays: false, unconnected: 1 });
    await waitFor(() => { expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ untold: true })); });
  });

  it("asks before it goes on without having told everyone", async () => {
    const { order, onReady } = close({ unsent: 1, channelStays: false });
    await screen.findByRole("heading", { name: c.untold.heading });
    expect(order.includes("devices")).toBe(false);
    await userEvent.setup().click(screen.getByRole("button", { name: c.untold.go }));
    await waitFor(() => { expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ untold: true })); });
  });

  it("does not wipe the keys while a channel is still there, unless the person says so", async () => {
    const net = { unsent: 0, channelStays: true };
    const { onReady } = close(net);
    await screen.findByText(c.left.channels(1));
    expect(onReady).not.toHaveBeenCalled();
    net.channelStays = false;
    await userEvent.setup().click(screen.getByRole("button", { name: c.stuck.again }));
    await waitFor(() => { expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ channels: 0 })); });
  });
});

const LEFT: Left = { baseUrl: "https://om-relay.mine.workers.dev", whose: "mine", othersHere: 0, untold: false, channels: 0, mailboxes: 0, devices: DEVICES, backups: [], friendUntold: false, copyHere: false };
function after(left: Partial<Left>, use: BeaconUse, removal?: Partial<BeaconRemoval>) {
  const start = vi.fn(() => Promise.resolve(true));
  const r: BeaconRemoval = { start, startPending: () => false, isReturn: () => false, finish: () => Promise.resolve({ kind: "removed", revokeFailed: false }), ...removal };
  const clear = vi.fn();
  const leaving = { look: () => Promise.resolve(use), removal: () => r, clear } as unknown as Leaving;
  const onDone = vi.fn();
  render(<LeftBehind leaving={leaving} left={{ ...LEFT, ...left }} onDone={onDone} />);
  return { start, clear, onDone };
}
const MINE: BeaconUse = { whose: "mine", guests: 0, devices: 0 };

describe("what is left after a profile was deleted", () => {
  it("offers to remove the Beacon, says what guests lose, and signs in only after a second yes", async () => {
    const { start } = after({}, { ...MINE, guests: 2 });
    await screen.findByText(l.guests(2));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: l.remove }));
    expect(screen.getByText(l.guests(2))).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: l.confirm.yes }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("does not claim that nobody uses it when it could not ask", async () => {
    after({}, { ...MINE, guests: null });
    expect(await screen.findByText(l.guestsUnknown)).toBeTruthy();
  });

  it("kept, refused, failed or unknown: it is not called removed, and the page says what is left and how to remove it", async () => {
    after({}, MINE);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: l.keep }));
    expect(screen.getByText(l.left.beacon(LEFT.baseUrl))).toBeTruthy();
    expect(screen.getByRole("button", { name: l.byHandInfo })).toBeTruthy();
    for (const reason of ["declined", "unknown", "still_there"] as const) {
      cleanup();
      after({}, MINE, { isReturn: () => true, finish: () => Promise.resolve({ kind: "failed", reason, revokeFailed: false }) });
      expect((await screen.findByRole("alert")).textContent).toBe(l.failed[reason]);
      expect(screen.queryByRole("heading", { name: l.removedHeading })).toBeNull();
      await user.click(screen.getByRole("button", { name: l.stop }));
      expect(screen.getByText(l.left.beacon(LEFT.baseUrl))).toBeTruthy();
    }
  });

  it("says it is removed once it is, and still names a backup", async () => {
    const { onDone, clear } = after({ backups: ["https://b.example"], mailboxes: 1 }, MINE, { isReturn: () => true });
    await screen.findByRole("heading", { name: l.removedHeading });
    expect(screen.queryByText(l.left.beacon(LEFT.baseUrl))).toBeNull();
    expect(screen.queryByText(c.left.mailboxes(1))).toBeNull();
    expect(screen.getByText(l.left.backup("https://b.example"))).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: l.done }));
    expect(clear).toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it("never offers to remove a Beacon another device set up, or one other profiles here use", () => {
    after({ whose: "shared" }, { whose: "shared", guests: null, devices: null });
    expect(screen.queryByRole("button", { name: l.remove })).toBeNull();
    expect(screen.getByText(l.left.shared(LEFT.baseUrl))).toBeTruthy();
    cleanup();
    after({ othersHere: 1, channels: 1 }, MINE);
    expect(screen.queryByRole("button", { name: l.remove })).toBeNull();
    expect(screen.getByText(l.left.beaconInUse(LEFT.baseUrl))).toBeTruthy();
  });
});
