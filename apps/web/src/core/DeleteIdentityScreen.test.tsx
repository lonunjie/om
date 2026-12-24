// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import { asProfileId } from "@om/platform-api";
import type { CoreQuery } from "@om/platform-api";
import { createActionRegistry } from "@om/ui";
import { DeleteIdentityScreen, type DeleteIdentityProps } from "./DeleteIdentityScreen";
import { deleteIdentityCopy as c, useExistingCopy } from "../copy/en";

afterEach(cleanup);

const account = "ab".repeat(32);

function mount(canClose: boolean, extra: Partial<DeleteIdentityProps> = {}) {
  const profileId = asProfileId("me");
  const harness = createHarness({ env: {}, clock: () => 1000 });
  harness.seedProfile({ profileId, label: "Me", conversations: [], introductions: [] });
  const dispatched: unknown[] = [];
  // The harness has no account id; add the two fields Core's devices view carries for this page.
  const client = new Proxy(harness, {
    get(target, key, receiver) {
      if (key === "query") {
        return async (q: CoreQuery) => {
          const v: unknown = await target.query(q as never);
          return q.kind === "GetDevices" ? { ...(v as object), accountId: account, canCloseIdentity: canClose } : v;
        };
      }
      if (key === "dispatch") return async (i: unknown) => { dispatched.push(i); return target.dispatch(i as never); };
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  const services = { client, registry: createActionRegistry(), ctx: harness.contextFor(profileId) };
  const onClosed = vi.fn();
  render(<DeleteIdentityScreen services={services} onClosed={onClosed} {...extra} />);
  return { dispatched, onClosed };
}

describe("Delete this identity", () => {
  it("offers the button only after the person ticks that they understand, and asks Core to confirm closing that account", async () => {
    const { dispatched } = mount(true);
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: c.action });
    expect(button.disabled).toBe(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: c.understand }));
    expect(button.disabled).toBe(false);
    await user.click(button);
    await vi.waitFor(() => { expect(dispatched).toContainEqual(expect.objectContaining({ kind: "IssueConfirmation", intentKind: "CloseIdentity", target: account })); });
  });

  it("says plainly when this device can't delete the identity, and offers no button", async () => {
    mount(false);
    expect(await screen.findByText(c.notHere)).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.action })).toBeNull();
  });

  it("to use another OM instead: its own words, who can't be told, and a way back", async () => {
    const onBack = vi.fn();
    const { dispatched } = mount(true, { switching: { onBack }, unconnected: 1, guest: true });
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: useExistingCopy.action })).disabled).toBe(true);
    for (const line of [...useExistingCopy.facts, c.unconnected(1)]) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText(c.guestWarning)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: useExistingCopy.back }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(dispatched).toEqual([]);
  });

  it("says beforehand what happens to channels, other devices and guests, and never that nobody uses a Beacon it can't ask", async () => {
    mount(true, { ownChannels: 2, beaconUse: () => Promise.resolve({ whose: "mine", guests: 3, devices: 1 }) });
    for (const line of [c.channels(2), c.devices, c.beaconMine, c.beaconGuests(3)]) expect(await screen.findByText(line)).toBeTruthy();
    cleanup();
    mount(true, { beaconUse: () => Promise.resolve({ whose: "shared", guests: null, devices: null }) });
    expect(await screen.findByText(c.beaconShared)).toBeTruthy();
    cleanup();
    mount(true, { othersHere: 1, beaconUse: () => Promise.resolve({ whose: "mine", guests: 0, devices: 1 }) });
    expect(await screen.findByText(c.beaconInUse)).toBeTruthy();
    expect(screen.queryByText(c.devices)).toBeNull();
  });
});
