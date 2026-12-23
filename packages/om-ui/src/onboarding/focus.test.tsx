// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
// Where focus is for a keyboard or screen-reader user after a first-run step that switched its own button off.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "@om/core-harness";
import { asProfileId } from "@om/platform-api";
import type { DeviceVault } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import { testCopy, testUnlockCopy } from "./__fixtures__/copy";
import { ProtectDevice } from "./ProtectDevice";
import { UnlockVault } from "./UnlockVault";

afterEach(cleanup);

const profileId = asProfileId("me");
const failed = { ok: false as const, reason: "storage_failed" as const };
/** Answers a tick later, so the busy page is really shown first. */
const later = () => new Promise<typeof failed>((resolve) => { setTimeout(() => { resolve(failed); }, 20); });

describe("focus after a device ceremony fails", () => {
  it("setup: the retry button takes it", async () => {
    const client = createHarness({ env: {}, clock: () => 1000 });
    const ctx = client.seedProfile({ profileId, label: "pending" });
    const copy = testCopy.protect;
    const vault = { createProfileVault: later } as unknown as DeviceVault;
    render(<ProtectDevice services={{ client, registry: createActionRegistry(), ctx }} vault={vault} copy={copy} onProtected={() => undefined} />);
    if (copy.name) await userEvent.type(screen.getByRole("textbox", { name: copy.name.label }), "Ana");
    await userEvent.click(screen.getByRole("button", { name: copy.action }));
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole("button", { name: copy.retry })); });
  });

  it("unlock: back on the unlock button", async () => {
    const copy = testUnlockCopy;
    const vault = { wrapping: () => Promise.resolve({ ok: true, wrapping: { passphraseProtected: false, method: "passkey" } }), unlock: later } as unknown as DeviceVault;
    render(<UnlockVault vault={vault} profileId={profileId} copy={copy} onUnlocked={() => undefined} />);
    const button = await screen.findByRole("button", { name: copy.unlock });
    await userEvent.click(button);
    await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe(copy.errors.storage_failed); });
    expect(document.activeElement).toBe(button);
  });
});
