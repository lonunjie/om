// @vitest-environment jsdom
// Changing the Home restarts the app in the same page (ConfiguredApp's `reconnect` takes RealApp away and puts a new one there).
// The words typed just before must be in the box again, and the old app's late write must not replace newer ones. Core, the vault
// and the shell are stood in for; RealApp and the draft store are the real ones.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import { asConversationId, asProfileId, type EncryptedKv } from "@om/platform-api";
import { RealApp } from "./RealApp";
import type { LockServices } from "./lockServices";
import type { DraftSync } from "./Shell";

const world = vi.hoisted(() => ({ disk: new Map<string, Uint8Array>(), waiting: [] as (() => void)[], hold: false }));
const ME = asProfileId("me");
const CHAT = asConversationId("g1");

vi.mock("@om/web-platform", async (original) => ({
  ...(await original<object>()),
  browserVaultEnv: () => ({ indexedDB: {} }),
  createWebDeviceVault: () => ({ wrapping: () => Promise.resolve({ ok: true, wrapping: { passphraseProtected: true, method: "passphrase" } }), lock: () => undefined }),
  // Writes land when the test lets them, as a slow disk would.
  createEncryptedKv: (): EncryptedKv => ({
    put: (k, v) => new Promise((resolve) => { const land = (): void => { world.disk.set(k, v); resolve({ ok: true }); }; if (world.hold) world.waiting.push(land); else land(); }),
    get: (k) => Promise.resolve({ ok: true, value: world.disk.get(k) }),
    delete: (k) => { world.disk.delete(k); return Promise.resolve({ ok: true }); },
    list: () => Promise.resolve({ ok: true, keys: [...world.disk.keys()] }),
  }),
}));
vi.mock("./registry", () => ({ createProfileRegistry: () => ({ list: () => Promise.resolve([ME]) }) }));
vi.mock("./loadCore", () => ({
  prepareGroups: () => Promise.resolve({ ok: false }), rememberOpenNewGroup: () => undefined,
  startCore: () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [] });
    return Promise.resolve(Object.assign(h, { openProfile: () => Promise.resolve(h.contextFor(ME)), closeProfile: () => undefined, dispose: () => undefined, written: () => Promise.resolve(), flush: () => Promise.resolve(), expressive: { available: () => false } }));
  },
}));
vi.mock("@om/ui", async (original) => ({
  ...(await original<object>()),
  DeviceNotices: () => null,
  UnlockVault: ({ onUnlocked }: { readonly onUnlocked: () => void }) => { useEffect(onUnlocked, []); return null; },
}));
vi.mock("./Shell", () => ({
  Shell: ({ draftSync, lock }: { readonly draftSync: DraftSync; readonly lock: LockServices }) => {
    const [text, setText] = useState<string | null>(null);
    useEffect(() => { void draftSync.load().then((saved) => { setText((now) => now ?? saved.get(CHAT) ?? ""); }); }, [draftSync]);
    return <><button type="button" onClick={() => { void lock.lockNow(); }}>Lock</button><textarea aria-label="Message" data-loaded={text !== null} value={text ?? ""} onChange={(e) => { setText(e.target.value); draftSync.save(CHAT, e.target.value); }} /></>;
  },
}));

afterEach(() => { cleanup(); world.disk.clear(); world.waiting.length = 0; world.hold = false; });
const onDisk = (): string => new TextDecoder().decode(world.disk.get("ui/draft/g1"));
const box = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

it("words typed just before the app restarts against another Home are in the box again, and stay the newest on disk", async () => {
  const user = userEvent.setup();
  const old = render(<RealApp provider={null} />);
  await waitFor(() => { expect(box().dataset["loaded"]).toBe("true"); });
  await user.type(box(), "typed just now");
  world.hold = true;
  old.unmount(); // before the store's own timer has fired
  render(<RealApp provider={null} />);
  await waitFor(() => { box(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  world.hold = false;
  await act(async () => { for (const land of world.waiting.splice(0)) land(); await Promise.resolve(); });
  await waitFor(() => { expect(box().dataset["loaded"]).toBe("true"); });
  expect(box().value).toBe("typed just now");

  await user.type(box(), " and more");
  await act(async () => { await new Promise((r) => setTimeout(r, 800)); }); // longer than any store's timer, old or new
  expect(world.waiting).toHaveLength(0);
  expect(onDisk()).toBe("typed just now and more");
});

it("words typed while locking still writes the drafts are written too, before the lock", async () => {
  const user = userEvent.setup();
  render(<RealApp provider={null} />);
  await waitFor(() => { expect(box().dataset["loaded"]).toBe("true"); });
  const before = box();
  await user.type(before, "half");
  world.hold = true;
  await user.click(screen.getByRole("button", { name: "Lock" }));
  await waitFor(() => { expect(world.waiting).toHaveLength(1); });
  await user.type(before, " a thought");
  world.hold = false;
  await act(async () => { for (const land of world.waiting.splice(0)) land(); await Promise.resolve(); });
  await waitFor(() => { expect(box()).not.toBe(before); expect(box().dataset["loaded"]).toBe("true"); }); // locked and unlocked again
  expect(box().value).toBe("half a thought");
  expect(onDisk()).toBe("half a thought");
});
