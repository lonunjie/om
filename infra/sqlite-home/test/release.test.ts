// SPDX-License-Identifier: AGPL-3.0-or-later
// The signed Beacon release and its updater (ADR-0477), built and signed with throwaway keys. The archives hold a stand-in runtime: what is
// under test is what gets installed and when, not Node. A real install under systemd is .github/workflows/beacon.yml.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { delegate, mkOnline, mkRoot, pinOf } from "../../../apps/web/build/testkit";
import { MANIFEST_FILE, type Trust } from "../src/ctl/release";
import { evaluate, passed, render, type Facts } from "../src/ctl/check";
import { replaceableCaddyfile } from "../src/ctl/system";
import { UPDATE_DELAY_MS, backupData, readState, update, type Host, type Paths } from "../src/ctl/update";

const beaconRoot = new URL("../", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "om-beacon-release-test-"));
const roots = [mkRoot("raw"), mkRoot("raw"), mkRoot("raw")];
const online = mkOnline();
const pin = pinOf(roots, 2);
const trust: Trust = { roots: pin.keys, threshold: pin.threshold, pq: null };
const released = Date.now();
const releases = new Map<string, string>();

function build(version: string): string {
  const r = spawnSync("node", [join(beaconRoot, "release/build.mjs"), "--sign-with-key-file", join(tmp, "online.pem"), "--test-roots-file", join(tmp, "roots.json"),
    "--delegation", join(tmp, "delegation.json"), "--key-id", "online-1", "--node-dir", join(tmp, "node"), "--version", version, "--released-at", new Date(released).toISOString(),
    "--allow-dirty", "--out", join(tmp, "out")], { encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITE_|OM_)/i.test(k))) });
  if (r.status !== 0) throw new Error(`release build failed:\n${r.stdout}\n${r.stderr}`);
  return join(tmp, "out", version);
}

beforeAll(() => {
  writeFileSync(join(tmp, "online.pem"), online.pem);
  writeFileSync(join(tmp, "roots.json"), JSON.stringify({ roots: pin.keys, threshold: pin.threshold }));
  writeFileSync(join(tmp, "delegation.json"), JSON.stringify(delegate({ roots: roots.slice(0, 2), online, now: released })));
  const nodeVersion = (JSON.parse(readFileSync(join(beaconRoot, "release/node.json"), "utf8")) as { version: string }).version;
  const sums: Record<string, string> = {};
  mkdirSync(join(tmp, "node"));
  for (const arch of ["x64", "arm64"]) {
    const name = `node-v${nodeVersion}-linux-${arch}`;
    mkdirSync(join(tmp, "stand-in", name, "bin"), { recursive: true });
    writeFileSync(join(tmp, "stand-in", name, "bin/node"), "stand-in");
    writeFileSync(join(tmp, "stand-in", name, "LICENSE"), "stand-in");
    execFileSync("tar", ["-czf", join(tmp, "node", `${name}.tar.gz`), "-C", join(tmp, "stand-in"), name]);
    sums[arch] = createHash("sha256").update(readFileSync(join(tmp, "node", `${name}.tar.gz`))).digest("hex");
  }
  writeFileSync(join(tmp, "node/sha256.json"), JSON.stringify(sums));
  for (const v of ["0.1.0", "0.1.1", "0.1.2"]) releases.set(v, build(v));
}, 180_000);
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

let seq = 0;
function machine(over: Partial<Host> = {}) {
  const base = join(tmp, `machine-${String(seq++)}`);
  const paths: Paths = { program: join(base, "opt"), data: join(base, "data"), backups: join(base, "backups") };
  mkdirSync(paths.data, { recursive: true });
  const host: Host = { arch: "x64", now: () => released, selfTest: () => Promise.resolve(true), restart: () => Promise.resolve(), healthy: () => Promise.resolve(true), ...over };
  const running = (): string => readlinkSync(join(paths.program, "current"));
  const apply = (version: string, now = false, source = releases.get(version) ?? "") => update(paths, host, { source, now, trust });
  return { paths, host, running, apply };
}
const later = () => released + UPDATE_DELAY_MS;

describe("beacon release", () => {
  it("holds one signed archive per processor and an installer with everything filled in", () => {
    const dir = releases.get("0.1.0") ?? "";
    expect(readdirSync(dir).sort()).toEqual(["SHA256SUMS", MANIFEST_FILE, "install.sh", "om-beacon-0.1.0-linux-arm64.tar.gz", "om-beacon-0.1.0-linux-x64.tar.gz"].sort());
    const script = readFileSync(join(dir, "install.sh"), "utf8");
    expect(script).not.toMatch(/@[A-Z0-9_]+@/);
    expect(spawnSync("sh", ["-n", join(dir, "install.sh")]).status).toBe(0);
    const inside = execFileSync("tar", ["-tzf", join(dir, "om-beacon-0.1.0-linux-x64.tar.gz")], { encoding: "utf8" });
    for (const file of ["node", "beacon.mjs", "ctl.mjs", "verify-chain.mjs", "LICENSE"]) expect(inside).toContain(`./${file}\n`);
  });

  it("installs, waits a week before updating by itself, keeps the previous version and never goes back", async () => {
    const m = machine();
    expect(await m.apply("0.1.0", true)).toMatchObject({ result: "installed", version: "0.1.0" });
    expect(await m.apply("0.1.1")).toMatchObject({ result: "waiting" });
    expect(m.running()).toBe("versions/0.1.0");
    m.host.now = later;
    expect(await m.apply("0.1.1")).toMatchObject({ result: "installed", previous: "0.1.0" });
    expect(await m.apply("0.1.0", true)).toMatchObject({ result: "older" });
    expect(await m.apply("0.1.2", true)).toMatchObject({ result: "installed" });
    expect(readdirSync(join(m.paths.program, "versions")).sort()).toEqual(["0.1.1", "0.1.2"]);
  });

  it("rolls back a version that does not answer and does not try it again on its own", async () => {
    let good = true;
    const m = machine({ now: later, healthy: () => Promise.resolve(good || m.running() === "versions/0.1.0") });
    await m.apply("0.1.0", true);
    good = false;
    expect(await m.apply("0.1.1")).toMatchObject({ result: "rolled-back" });
    expect(m.running()).toBe("versions/0.1.0");
    expect(await m.apply("0.1.1")).toMatchObject({ result: "failed-before" });
    good = true;
    expect(await m.apply("0.1.1", true)).toMatchObject({ result: "installed" });
    expect(readState(m.paths).failed).toEqual([]);
  });

  it("never switches to a version that fails its own start-up check", async () => {
    let restarts = 0;
    const m = machine({ now: later, restart: () => { restarts++; return Promise.resolve(); } });
    await m.apply("0.1.0", true);
    m.host.selfTest = () => Promise.resolve(false);
    expect(await m.apply("0.1.1")).toMatchObject({ result: "rolled-back" });
    expect([m.running(), restarts]).toEqual(["versions/0.1.0", 1]);
  });

  it("installs nothing that is not the signed release", async () => {
    const tampered = (edit: (dir: string) => void): string => {
      const dir = join(tmp, `tampered-${String(seq++)}`);
      cpSync(releases.get("0.1.0") ?? "", dir, { recursive: true });
      edit(dir);
      return dir;
    };
    const cases = [
      tampered((d) => { writeFileSync(join(d, "om-beacon-0.1.0-linux-x64.tar.gz"), "not it"); }),
      tampered((d) => { writeFileSync(join(d, MANIFEST_FILE), readFileSync(join(d, MANIFEST_FILE), "utf8").replace('"0.1.0"', '"9.0.0"')); }),
    ];
    for (const source of cases) {
      const m = machine();
      await expect(m.apply("0.1.0", true, source)).rejects.toThrow();
      expect(existsSync(join(m.paths.program, "current"))).toBe(false);
    }
    const m = machine();
    // Against the real pinned roots, a release signed with throwaway keys does not verify.
    await expect(update(m.paths, m.host, { source: releases.get("0.1.0") ?? "", now: true })).rejects.toThrow(/signature/);
    await expect(update(m.paths, m.host, { source: "http://example.org/", trust })).rejects.toThrow(/https or from a folder/);
  });

  it("backs up each database and keeps three", async () => {
    const m = machine();
    const db = new DatabaseSync(join(m.paths.data, "queue--ab.sqlite"));
    db.exec("CREATE TABLE t (v); INSERT INTO t VALUES (1)");
    db.close();
    writeFileSync(join(m.paths.data, "home.sqlite"), "");
    let last = "";
    for (let i = 0; i < 5; i++) last = (await backupData(m.paths, released + i * 1000)) ?? "";
    expect(readdirSync(m.paths.backups)).toHaveLength(3);
    expect(readdirSync(last)).toEqual(["queue--ab.sqlite"]);
  });

  it("checks each part and says what to fix", () => {
    const good: Facts = { installed: "0.1.0", running: true, answers: true, setupValueSet: true, domain: "beacon.example.org", https: true, updateTimer: true, backupTimer: true,
      backupAge: 1000, autoUpdates: true, osUpdates: true, failedReleases: [], freeDiskBytes: 5e9 };
    expect(passed(evaluate(good))).toBe(true);
    expect(passed(evaluate({ ...good, autoUpdates: false, failedReleases: ["0.1.1"] }))).toBe(true); // warnings, not failures
    for (const bad of [{ https: false }, { updateTimer: false }, { backupAge: null }, { setupValueSet: false }, { answers: false }]) {
      const lines = evaluate({ ...good, ...bad });
      expect(passed(lines)).toBe(false);
      expect(render(lines)).toMatch(/FAIL[^\n]*\n\s+fix: /);
    }
    expect(evaluate({ ...good, https: null })).toHaveLength(evaluate(good).length - 1);
  });

  it("only writes over a web-server configuration that is ours or untouched", () => {
    expect(replaceableCaddyfile("# a comment\n:80 {\n\troot * /usr/share/caddy\n\tfile_server\n}\n")).toBe(true);
    expect(replaceableCaddyfile("example.org {\n\treverse_proxy :3000\n}\n")).toBe(false);
  });
});
