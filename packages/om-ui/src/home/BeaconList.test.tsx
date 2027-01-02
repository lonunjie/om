// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "../onboarding/__fixtures__/copy";
import { BeaconList, type BeaconListCopy, type BeaconListServices } from "./BeaconList";

afterEach(cleanup);
const copy: BeaconListCopy = {
  heading: "Beacons in your account",
  signIn: { ...testCopy.relay.cloudflare.signIn, start: "Show my Beacons" },
  count: (n) => `${String(n)} here`,
  use: { main: "In use", backup: "Backup", unsure: "Not sure" },
  mainElsewhere: "Elsewhere",
  remove: (name) => `Remove ${name}`,
  confirm: { heading: (name) => `Remove ${name}?`, body: "Data is destroyed", files: (b) => `Files stay in ${b}`, yes: "Delete it", no: "Keep it" },
  removing: "Removing", removed: (name) => `${name} removed`, unknown: (name) => `${name} unknown`, notRemoved: (name) => `${name} kept`, done: "Done",
};
const services = (over: Partial<BeaconListServices> = {}): BeaconListServices => ({
  start: vi.fn(() => Promise.resolve(true)), startPending: () => false, isReturn: () => true,
  finish: vi.fn(() => Promise.resolve({ kind: "listed" as const, mainElsewhere: false, beacons: [{ name: "om-relay", use: "main" as const }, { name: "om-relay-2", files: "om-files-om-relay-2" }] })),
  remove: vi.fn(() => Promise.resolve("removed" as const)), done: vi.fn(() => Promise.resolve(false)), ...over,
});

describe("Beacons in your account", () => {
  it("starts nothing by itself", () => {
    const s = services({ isReturn: () => false });
    render(<BeaconList services={s} copy={copy} />);
    expect(s.start).not.toHaveBeenCalled();
    expect(s.finish).not.toHaveBeenCalled();
  });

  it("offers removal only for a Beacon not in use, and only after the confirm", async () => {
    const s = services();
    render(<BeaconList services={s} copy={copy} />);
    expect(await screen.findByText("2 here")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove om-relay" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove om-relay-2" }));
    expect(screen.getByText("Data is destroyed")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(s.remove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remove om-relay-2" }));
    expect(screen.getByText("Files stay in om-files-om-relay-2")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete it" }));
    expect(s.remove).toHaveBeenCalledWith("om-relay-2");
    expect(await screen.findByText("om-relay-2 removed")).toBeTruthy();
    expect(screen.getByText("Files stay in om-files-om-relay-2")).toBeTruthy();
    expect(screen.getByText("1 here")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(s.done).toHaveBeenCalled();
  });

  it("keeps the Beacon listed when it was not removed, and hands the permission back on leaving", async () => {
    const s = services({ remove: vi.fn(() => Promise.resolve("failed" as const)) });
    const { unmount } = render(<BeaconList services={s} copy={copy} />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove om-relay-2" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete it" }));
    expect(await screen.findByText("om-relay-2 kept")).toBeTruthy();
    expect(screen.getByText("2 here")).toBeTruthy();
    unmount();
    expect(s.done).toHaveBeenCalled();
  });
});
