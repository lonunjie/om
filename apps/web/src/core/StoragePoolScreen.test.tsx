// @vitest-environment jsdom
// The storage screen over the real pool service, with Core and the stores stood in for.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryBlobStore, type PoolOp, type PoolReply, type PoolView } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError } from "@om/provider-http";
import type { PoolDevicePort } from "../pool/device";
import { createPoolService } from "../pool/service";
import { StoragePoolScreen } from "./StoragePoolScreen";

const OFF: PoolView = { on: false, code: null, recoveryKey: false, needsRecoveryKey: true, poolId: null, listName: null, stores: [], files: [], removedPieces: [] };
const ON: PoolView = { ...OFF, on: true, recoveryKey: true, needsRecoveryKey: false, poolId: "ab".repeat(32), listName: "pool/x/list/y" };

type Drive = NonNullable<Parameters<typeof createPoolService>[0]["drive"]>;

function setup(start: PoolView = OFF, more: { readonly drive?: Drive; readonly now?: () => number; readonly device?: PoolDevicePort } = {}) {
  let view = start;
  const ops: PoolOp[] = [];
  const kept = new Map<string, Uint8Array>();
  const kv: EncryptedKv = {
    put: (k, v) => { kept.set(k, v); return Promise.resolve({ ok: true }); },
    get: (k) => { const value = kept.get(k); return Promise.resolve(value === undefined ? { ok: false, reason: "not_found" } : { ok: true, value }); },
    delete: (k) => { kept.delete(k); return Promise.resolve({ ok: true }); },
    list: () => Promise.resolve({ ok: true, keys: [...kept.keys()] }),
  };
  const core = (op: PoolOp): Promise<PoolReply> => {
    ops.push(op);
    if (op.op === "turn_on") {
      if (op.secret !== "right key") return Promise.resolve({ refused: "wrong_key" });
      view = ON;
    }
    if (op.op === "add_store") view = { ...view, stores: [...view.stores, { storeId: `s${String(view.stores.length)}`, store: op.store, label: op.label, location: op.location, cap: op.cap ?? 0 }] };
    if (op.op === "set_device") {
      const mine = { storeId: "me", store: op.durable ? 3 : 5, label: op.label, location: "device:me", cap: op.cap, mine: true } as const;
      view = { ...view, stores: [...view.stores.filter((s) => s.mine !== true), mine] };
    }
    if (op.op === "forget_store") view = { ...view, stores: view.stores.filter((s) => s.storeId !== op.storeId) };
    if (op.op === "list_object") return Promise.resolve({ name: "n", bytes: "00" });
    return Promise.resolve({ view });
  };
  const pool = createPoolService({
    core,
    open: () => Promise.resolve(null),
    kv,
    ownBeacon: () => Promise.resolve("https://home.example"),
    beaconStore: () => Promise.resolve({ ...createMemoryBlobStore(), pools: () => Promise.reject(new PoolStoreError("unavailable")) }),
    s3Store: (_, keys) => (keys.secretAccessKey === "good" ? createMemoryBlobStore() : { ...createMemoryBlobStore(), pools: () => Promise.reject(new PoolStoreError("unauthorized")) }),
    ...more,
  });
  const saved: string[] = [];
  render(<StoragePoolScreen pool={pool} save={(file) => { saved.push(file.name); return Promise.resolve(); }} />);
  return { ops, kept, pool, saved };
}

afterEach(cleanup);

describe("your own storage", () => {
  it("is off until the recovery key turns it on", async () => {
    const user = userEvent.setup();
    setup();
    await user.type(await screen.findByLabelText("Recovery key"), "wrong");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That key does not match");
    await user.type(screen.getByLabelText("Recovery key"), "right key");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("Where files are kept")).toBeTruthy();
    expect(screen.getByText("Add two places so every file has two copies")).toBeTruthy();
  });

  it("adds a NAS once its keys are accepted, keeps the keys on the device, and says when the Beacon has no storage", async () => {
    const user = userEvent.setup();
    const { kept, ops } = setup(ON);
    await user.click(await screen.findByRole("button", { name: "Use my Beacon" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Can't reach that storage");

    await user.click(screen.getByText("Add S3 storage or a NAS"));
    await user.type(screen.getByLabelText("Address, like https://host/bucket"), "https://nas.example/om");
    await user.type(screen.getByLabelText("Access key"), "me");
    await user.type(screen.getByLabelText("Secret key"), "bad");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The storage did not accept those keys");
    expect(kept.size).toBe(0);

    await user.clear(screen.getByLabelText("Secret key"));
    await user.type(screen.getByLabelText("Secret key"), "good");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("button", { name: "Remove nas.example" })).toBeTruthy();
    expect([...kept.keys()]).toEqual(["pool-s3:https://nas.example/om"]);
    // The list carries where the store is, never a key.
    expect(JSON.stringify(ops)).not.toContain("good");
  });

  it("says how many copies a file has, never that one is safe", async () => {
    const file = { fileId: "f", name: "trip.mp4", mediaType: "video/mp4", size: 2_000_000, addedMs: 0, copies: 1, pieces: [] };
    setup({ ...ON, files: [file, { ...file, fileId: "g", name: "b.pdf", copies: 2 }] });
    expect(await screen.findByText(/Only 1 copy/)).toBeTruthy();
    expect(screen.getByText(/2 copies/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/safe/i);
  });

  it("uses Google Drive up to 10 GB, asks for another sign-in after its hour, and ends the grant on remove", async () => {
    const user = userEvent.setup();
    let clock = 0;
    let account = "1234";
    const revoked: string[] = [];
    const answers: (string | null)[] = [null, "first", "second", "third"];
    const { ops, kept, pool } = setup(ON, {
      now: () => clock,
      drive: {
        signIn: () => { const token = answers.shift(); return Promise.resolve(token ? { token, expiresAt: clock + 3_600_000 } : null); },
        account: () => Promise.resolve(account),
        store: () => createMemoryBlobStore(),
        revoke: (token) => { revoked.push(token); return Promise.resolve(); },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Use Google Drive" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Google sign-in didn't finish");
    await user.click(screen.getByRole("button", { name: "Use Google Drive" }));
    expect(await screen.findByRole("button", { name: "Remove Google Drive" })).toBeTruthy();
    expect(ops.find((o) => o.op === "add_store")).toEqual({ op: "add_store", store: 4, label: "Google Drive", location: "gdrive:1234", cap: 10_000_000_000 });
    expect(JSON.stringify(ops)).not.toContain("first");
    // The token is nowhere on the device.
    expect(kept.size).toBe(0);
    expect(screen.queryByRole("button", { name: "Use Google Drive" })).toBeNull();

    clock = 3_600_000;
    await pool.resume();
    expect(await screen.findByText("Signed out")).toBeTruthy();
    account = "999";
    await user.click(screen.getByRole("button", { name: "Sign in to Google Drive" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That is a different Google account");
    account = "1234";
    await user.click(screen.getByRole("button", { name: "Sign in to Google Drive" }));
    await vi.waitFor(() => { expect(screen.queryByText("Signed out")).toBeNull(); });

    await user.click(screen.getByRole("button", { name: "Remove Google Drive" }));
    await vi.waitFor(() => { expect(revoked).toEqual(["third"]); });
  });

  it("does not offer Drive in a build without it", async () => {
    setup(ON);
    await screen.findByText("Where files are kept");
    expect(screen.queryByRole("button", { name: "Use Google Drive" })).toBeNull();
  });

  const port = (over: Partial<PoolDevicePort> = {}): PoolDevicePort => ({ label: "Android", durable: () => Promise.resolve(true), free: () => Promise.resolve(100e9), unmetered: () => true, ...over });

  it("keeps files on this device by default, at most 5 GB, and stays off once switched off", async () => {
    const user = userEvent.setup();
    const { ops, pool } = setup(ON, { device: port() });
    expect(await screen.findByText("This device")).toBeTruthy();
    expect(ops.find((o) => o.op === "set_device")).toEqual({ op: "set_device", label: "Android", cap: 5_000_000_000, durable: true });
    await user.click(screen.getByRole("button", { name: "Remove This device" }));
    await vi.waitFor(() => { expect(screen.queryByText("This device")).toBeNull(); });
    await pool.resume();
    expect(ops.filter((o) => o.op === "set_device")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Keep files on this device" }));
    expect(await screen.findByText("This device")).toBeTruthy();
    await user.clear(screen.getByLabelText("Space on this device (GB)"));
    await user.type(screen.getByLabelText("Space on this device (GB)"), "2");
    await user.click(screen.getByRole("button", { name: "Change the limit" }));
    await vi.waitFor(() => { expect(ops.filter((o) => o.op === "set_device").at(-1)).toMatchObject({ cap: 2_000_000_000 }); });
    // Turning the pool off does not make the place again on the way out.
    const made = ops.filter((o) => o.op === "set_device").length;
    await user.click(screen.getByRole("button", { name: "Turn off on this device" }));
    await vi.waitFor(() => { expect(ops.some((o) => o.op === "turn_off")).toBe(true); });
    expect(ops.filter((o) => o.op === "set_device")).toHaveLength(made);
  });

  it("says a browser that may clear the files does not count, and that files wait on mobile data", async () => {
    setup(ON, { device: port({ durable: () => Promise.resolve(false), unmetered: () => false }) });
    expect(await screen.findByText("Not counted as a copy: this browser may clear it")).toBeTruthy();
    expect(screen.getByText("New files wait for Wi-Fi")).toBeTruthy();
    // The device is no second place while it does not count.
    expect(screen.getByText("Add two places so every file has two copies")).toBeTruthy();
  });

  it("keeps nothing by itself on a nearly full device", async () => {
    const { ops } = setup(ON, { device: port({ free: () => Promise.resolve(100e6) }) });
    expect(await screen.findByRole("button", { name: "Keep files on this device" })).toBeTruthy();
    expect(ops.some((o) => o.op === "set_device")).toBe(false);
  });

  it("shows a file that is only on a device that is not here, without offering to save it", async () => {
    const other = { storeId: "p", store: 3, label: "iPhone", location: "device:p", cap: 1 } as const;
    const piece = { blobId: "b", name: "pool/x/piece/b", size: 5, stores: ["p"], digest: "00" };
    setup({ ...ON, stores: [other], files: [{ fileId: "f", name: "trip.mp4", mediaType: "video/mp4", size: 5, addedMs: 0, copies: 1, pieces: [piece] }] });
    expect(await screen.findByText("Only on another device")).toBeTruthy();
    expect(screen.getByText("Your other device (iPhone)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save trip.mp4" })).toBeNull();
  });
});
