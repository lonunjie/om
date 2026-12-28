// @vitest-environment jsdom
// The storage screen over the real pool service, with Core and the stores stood in for.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryBlobStore, type PoolOp, type PoolReply, type PoolView } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError } from "@om/provider-http";
import { createPoolService } from "../pool/service";
import { StoragePoolScreen } from "./StoragePoolScreen";

const OFF: PoolView = { on: false, code: null, recoveryKey: false, needsRecoveryKey: true, poolId: null, listName: null, stores: [], files: [], removedPieces: [] };
const ON: PoolView = { ...OFF, on: true, recoveryKey: true, needsRecoveryKey: false, poolId: "ab".repeat(32), listName: "pool/x/list/y" };

type Drive = NonNullable<Parameters<typeof createPoolService>[0]["drive"]>;

function setup(start: PoolView = OFF, more: { readonly drive?: Drive; readonly now?: () => number } = {}) {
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
  render(<StoragePoolScreen pool={pool} />);
  return { ops, kept, pool };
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
});
