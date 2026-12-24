// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupCallBar, type GroupCallBarProps, type GroupCallCopy } from "./GroupCallBar";
import { ThemeProvider } from "../shell/theme/ThemeProvider";

afterEach(cleanup);

const copy: GroupCallCopy = {
  region: "Group call", start: "Start a call", startVideo: "Start a video call", join: "Join the call", joinVideo: "Join with video",
  inCall: (n) => `${String(n)} in a call here`, joinedTitle: (n) => `In the call, ${String(n)} people`, alone: "Waiting for others",
  leave: "Leave call", mute: "Mute", unmute: "Unmute", cameraOn: "Camera on", cameraOff: "Camera off", someone: "Someone",
  you: "You", otherDevice: "Other device", yourOtherDeviceVideo: "Video from your other device",
  youElsewhere: (n) => `You are in it on your other device, others: ${String(n)}`,
  aloneOnTwoDevices: "On two devices", mutedForOtherDevice: "Muted for your other device",
  preparing: "Preparing", tooMany: "Too many for a direct call",
  peer: { connecting: "Connecting", active: "Connected", interrupted: "Reconnecting", failed: "Couldn't connect", unreachable: "Can't be reached privately" },
  errors: { unsupported: "Unsupported", permission: "No permission", device: "No device", connection: "No connection", refused: "Refused", noRelay: "No relay", noForwarder: "No forwarder", allowance: "Allowance" },
  notAudited: "Not independently audited; no security claims.",
};

function bar(props: Partial<GroupCallBarProps> = {}) {
  const handlers = { onJoin: vi.fn(), onLeave: vi.fn(), onToggle: vi.fn() };
  const rendered = render(<ThemeProvider><GroupCallBar copy={copy} waiting={0} joined={false} pending={false} video={false} muted={false}
    cameraOn={false} overLimit={false} peers={[]} error={null} {...handlers} {...props} /></ThemeProvider>);
  return { ...handlers, rendered };
}

describe("GroupCallBar", () => {
  it("offers to start a call in a quiet Room and to join one already running", () => {
    const quiet = bar();
    fireEvent.click(screen.getByRole("button", { name: /Start a video call/ }));
    expect(quiet.onJoin).toHaveBeenCalledWith(true);
    expect(screen.getByText(copy.notAudited)).toBeTruthy();
    cleanup();
    const running = bar({ waiting: 2 });
    expect(screen.getByRole("heading", { name: "2 in a call here" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Join the call/ }));
    expect(running.onJoin).toHaveBeenCalledWith(false);
  });

  it("shows who is in the call by the contact's own name, each peer's state, and the controls", async () => {
    const joined = bar({
      joined: true, video: true, cameraOn: true, overLimit: true,
      peers: [{ device: "a", name: "Ana", state: "active" }, { device: "b", name: null, state: "unreachable" }],
    });
    expect(screen.getByRole("heading", { name: "In the call, 3 people" })).toBeTruthy();
    expect(screen.getByText("Ana")).toBeTruthy();
    expect(screen.getByText("Someone")).toBeTruthy();
    expect(screen.getByText("Can't be reached privately")).toBeTruthy();
    expect(screen.getByText(copy.tooMany)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Mute/ }));
    fireEvent.click(screen.getByRole("button", { name: /Camera off/ }));
    fireEvent.click(screen.getByRole("button", { name: "Leave call" }));
    expect(joined.onToggle.mock.calls).toEqual([["audio"], ["video"]]);
    expect(joined.onLeave).toHaveBeenCalled();
    expect(await axe.run(joined.rendered.container, { rules: { "color-contrast": { enabled: false } } })).toMatchObject({ violations: [] });
  });

  it("counts people, not devices, and marks a further device as the same person's", () => {
    bar({ joined: true, muted: true, mutedForOtherDevice: true, peers: [
      { device: "a", name: "Maya", state: "active", other: "yours" },
      { device: "b", name: "Ana", state: "active" },
      { device: "c", name: "Ana", state: "active", other: "theirs" },
    ] });
    expect(screen.getByRole("heading", { name: "In the call, 2 people" })).toBeTruthy();
    expect(screen.getByText("You")).toBeTruthy();
    expect(screen.queryByText("Maya")).toBeNull();
    expect(screen.getAllByText("Ana")).toHaveLength(2);
    expect(screen.getAllByText("Other device")).toHaveLength(2);
    expect(screen.getByText("Muted for your other device")).toBeTruthy();
    cleanup();
    bar({ joined: true, peers: [{ device: "a", name: "Maya", state: "active", other: "yours" }] });
    expect(screen.getByRole("heading", { name: "On two devices" })).toBeTruthy();
    cleanup();
    bar({ onOtherDevice: true });
    expect(screen.getByRole("heading", { name: "You are in it on your other device, others: 0" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Join the call/ })).toBeTruthy();
  });

  it("states a refusal as an alert and waits alone without a peer list", () => {
    bar({ joined: true, error: "permission" });
    expect(screen.getByRole("alert").textContent).toBe("No permission");
    expect(screen.getByRole("heading", { name: "Waiting for others" })).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });
});
