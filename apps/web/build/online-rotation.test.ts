// Online release key rotation (deploy/KEY-CEREMONY.md steps 8 and 9, ADR-0182): a renewal keeps each key's own window, so the
// online key itself is replaced before its notAfter. These tests pin the tooling for that: per-key vault item and field names,
// the automatic choice of the newest valid key at release time, `gen-online` through a fake `bw`, and the one-delegation
// renewal that adds the new key, retires the old one and starts the PQ epoch.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildDelegation, generateRoot } from "./root-ceremony.mjs";
import { RELEASE_KEY_ID, VAULT_NOTE, currentReleaseKeyId, onlineKeyField, onlineKeyItemName, pemFromSecretText } from "./sign.mjs";

const tmp = mkdtempSync(join(tmpdir(), "om-online-rotation-"));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});
const CEREMONY = join(import.meta.dirname, "root-ceremony.mjs");
const DAY = 86_400_000;
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("per-key vault names", () => {
  it("the first key keeps its item; later keys get their own item and a field dated like the id", () => {
    expect(onlineKeyItemName(RELEASE_KEY_ID)).toBe(VAULT_NOTE);
    expect(onlineKeyField(RELEASE_KEY_ID)).toBe("ed25519-pkcs8-2026-10-28");
    expect(onlineKeyItemName("om-release-2027-01-05")).toBe("OM release signing key (ed25519) om-release-2027-01-05 - lonunjie");
    expect(onlineKeyField("om-release-2027-01-05")).toBe("ed25519-pkcs8-2027-01-05");
  });
  it("refuses ids that are not om-release-YYYY-MM-DD", () => {
    for (const bad of ["", "om-release-2027-1-5", "root-1234", "om-release-2027-01-05x", "../om-release-2027-01-05"]) {
      expect(() => onlineKeyItemName(bad)).toThrow(/om-release-YYYY-MM-DD/);
      expect(() => onlineKeyField(bad)).toThrow(/om-release-YYYY-MM-DD/);
    }
  });
});

describe("currentReleaseKeyId", () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const key = (keyId: string, from: number, to: number) => ({ keyId, alg: "ed25519", pub: "00".repeat(32), notBefore: iso(from), notAfter: iso(to) });
  const oldKey = key("om-release-2026-10-28", Date.parse("2026-10-28T14:54:37Z"), Date.parse("2027-01-26T14:54:37Z"));
  const newKey = key("om-release-2027-01-05", Date.parse("2027-01-05T00:00:00Z"), Date.parse("2027-04-05T00:00:00Z"));
  it("prefers the newest key that is valid now", () => {
    expect(currentReleaseKeyId({ keys: [oldKey, newKey], revoked: [] }, now)).toBe("om-release-2027-01-05");
  });
  it("skips revoked, expired and not-yet-valid keys", () => {
    expect(currentReleaseKeyId({ keys: [oldKey], revoked: [] }, now)).toBe("om-release-2026-10-28");
    expect(currentReleaseKeyId({ keys: [newKey], revoked: ["om-release-2027-01-05"] }, now)).toBeNull();
    expect(currentReleaseKeyId({ keys: [oldKey], revoked: [] }, Date.parse("2027-01-27T00:00:00Z"))).toBeNull();
    expect(currentReleaseKeyId({ keys: [newKey], revoked: [] }, Date.parse("2027-01-01T00:00:00Z"))).toBeNull();
  });
  it("is null for anything that is not a delegation", () => {
    expect(currentReleaseKeyId(null, now)).toBeNull();
    expect(currentReleaseKeyId({ keys: "x" }, now)).toBeNull();
  });
  it("the committed delegation resolves to the first key today", () => {
    const committed: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "../release-delegation.json"), "utf8"));
    expect(currentReleaseKeyId(committed, Date.parse("2026-12-11T00:00:00Z"))).toBe(RELEASE_KEY_ID);
  });
});

// A fake `bw` holding one vault of items (a JSON array in FAKE_BW_STATE); logs every argv to FAKE_BW_LOG.
const FAKE_BW = `#!/usr/bin/env node
const fs = require("node:fs");
const [state, log] = [process.env.FAKE_BW_STATE, process.env.FAKE_BW_LOG];
const args = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify(args) + "\\n");
const items = () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : []);
if (args[0] === "sync") { process.stdout.write("Syncing complete.\\n"); }
else if (args[0] === "get" && args[1] === "item") {
  const it = items().find((x) => x.name === args[2] || x.id === args[2]);
  if (!it) { process.stderr.write("Not found."); process.exit(1); }
  process.stdout.write(JSON.stringify(it));
} else if (args[0] === "create" && args[1] === "item") {
  const next = JSON.parse(Buffer.from(fs.readFileSync(0, "utf8").trim(), "base64").toString("utf8"));
  next.id = "item-" + (items().length + 1);
  if (process.env.FAKE_BW_CORRUPT) next.fields = next.fields.map((f) => ({ ...f, value: f.value.replace(/^./, (c) => (c === "A" ? "B" : "A")) }));
  fs.writeFileSync(state, JSON.stringify([...items(), next]));
  process.stdout.write(JSON.stringify(next));
} else { process.exit(2); }
`;
const fakeBw = join(tmp, "fake-bw.cjs");
writeFileSync(fakeBw, FAKE_BW);
chmodSync(fakeBw, 0o755);

const genOnline = (keyId: string, state: string, extraEnv: Record<string, string> = {}) => {
  const log = `${state}.log`;
  const r = spawnSync("node", [CEREMONY, "gen-online", "--key-id", keyId, "--bw-command", fakeBw], {
    encoding: "utf8", env: { ...process.env, FAKE_BW_STATE: state, FAKE_BW_LOG: log, ...extraEnv },
  });
  const items = existsSync(state) ? (JSON.parse(readFileSync(state, "utf8")) as { name: string; notes: string; fields: { name: string; value: string; type: number }[] }[]) : [];
  return { r, items, calls: existsSync(log) ? readFileSync(log, "utf8") : "" };
};

describe("gen-online", () => {
  it("stores a new key as its own item with a hidden dated field, and prints only public data", () => {
    const state = join(tmp, "vault-1.json");
    const { r, items, calls } = genOnline("om-release-2027-01-05", state);
    expect(r.status, r.stderr).toBe(0);
    expect(items).toHaveLength(1);
    const it0 = must(items[0]);
    expect(it0.name).toBe("OM release signing key (ed25519) om-release-2027-01-05 - lonunjie");
    expect(it0.fields).toHaveLength(1);
    expect(must(it0.fields[0]).name).toBe("ed25519-pkcs8-2027-01-05");
    expect(must(it0.fields[0]).type).toBe(1);
    expect(it0.notes).toContain("release-key-id: om-release-2027-01-05");
    const pub = /public key: +([0-9a-f]{64})/.exec(r.stdout)?.[1];
    expect(pub).toBeDefined();
    expect(it0.notes).toContain(`public-key: ${must(pub)}`);
    // the signing tool reads the same key back from that item and field
    const pem = pemFromSecretText(JSON.stringify(it0), "ed25519-pkcs8-2027-01-05");
    expect(pem).toMatch(/BEGIN PRIVATE KEY/);
    const secret = must(it0.fields[0]).value;
    expect(r.stdout + r.stderr).not.toContain(secret);
    expect(calls).not.toContain(secret); // never in argv
    expect(r.stdout).toContain("--online-pub");
  });
  it("refuses to reuse an id that already has an item", () => {
    const state = join(tmp, "vault-2.json");
    expect(genOnline("om-release-2027-01-05", state).r.status).toBe(0);
    const again = genOnline("om-release-2027-01-05", state);
    expect(again.r.status).toBe(1);
    expect(again.r.stderr).toMatch(/already exists/);
    expect(again.items).toHaveLength(1);
  });
  it("a corrupted write is caught by the read-back", () => {
    const { r } = genOnline("om-release-2027-01-06", join(tmp, "vault-3.json"), { FAKE_BW_CORRUPT: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/read-back|not a PKCS8|PKCS8|key/);
  });
  it("refuses a malformed key id before touching the vault", () => {
    const state = join(tmp, "vault-4.json");
    const { r, calls } = genOnline("online-1", state);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/om-release-YYYY-MM-DD/);
    expect(calls).toBe("");
  });
});

describe("the 2027-01 renewal as one delegation", () => {
  it("adds the new key with its own window, retires the old one, starts the PQ epoch and bumps the version", () => {
    const committed = JSON.parse(readFileSync(join(import.meta.dirname, "../release-delegation.json"), "utf8")) as { version: number };
    const now = Date.parse("2027-01-05T00:00:00Z");
    const fresh = generateRoot();
    const d = buildDelegation({
      prev: committed, now, expires: "+90d", pqRequired: true, revokeId: "om-release-2026-10-28",
      addKey: { keyId: "om-release-2027-01-05", pub: fresh.pub },
    });
    expect(d.version).toBe(committed.version + 1);
    expect(d.pqRequired).toBe(true);
    expect(d.revoked).toEqual(["om-release-2026-10-28"]);
    expect(d.keys.map((k: { keyId: string }) => k.keyId)).toEqual(["om-release-2027-01-05"]);
    expect(must(d.keys[0]).notAfter).toBe(d.expires); // the new key's window runs to the delegation's expiry
    expect(Date.parse(d.expires) - now).toBe(90 * DAY);
    expect(d.signatures).toEqual([]); // unsigned: the roots sign it in the ceremony
    expect(currentReleaseKeyId(d, now)).toBe("om-release-2027-01-05");
  });
});
