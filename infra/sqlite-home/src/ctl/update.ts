// SPDX-License-Identifier: AGPL-3.0-or-later
// Install, update, roll back and back up a Beacon on one machine (ADR-0477). Everything that touches the service manager or the running
// Beacon comes in through `Host`, so the whole flow runs in a test directory.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { MANIFEST_FILE, checkArtifact, compareVersions, verifyBeaconManifest, type Arch, type Manifest, type Trust } from "./release";

/** An ordinary release installs this long after it was published (ADR-0358, amendment 2, applied to this Beacon by ADR-0477). */
export const UPDATE_DELAY_MS = 7 * 86_400_000;
export const BACKUPS_KEPT = 3;
const MANIFEST_LIMIT = 256 * 1024;

export interface Paths { program: string; data: string; backups: string }
export interface Host {
  arch: Arch;
  now(): number;
  /** Starts the version in `dir` on a scratch directory and port and asks it for its capabilities. */
  selfTest(dir: string): Promise<boolean>;
  restart(): Promise<void>;
  /** True once the installed service answers. */
  healthy(): Promise<boolean>;
}
export interface State { version: string | null; delegationVersion: number; auto: boolean; failed: string[] }

const statePath = (p: Paths): string => join(p.program, "state.json");
export function readState(p: Paths): State {
  if (!existsSync(statePath(p))) return { version: null, delegationVersion: 0, auto: true, failed: [] };
  // A damaged state file stops the update rather than forgetting the floor it holds.
  return JSON.parse(readFileSync(statePath(p), "utf8")) as State;
}
export function writeState(p: Paths, s: State): void {
  mkdirSync(p.program, { recursive: true, mode: 0o755 });
  writeFileSync(`${statePath(p)}.new`, JSON.stringify(s, null, 2) + "\n");
  renameSync(`${statePath(p)}.new`, statePath(p));
}

/** Reads one file of a release from an https address or a local directory, refusing anything larger than `limit`. */
export async function fetchFile(source: string, name: string, limit: number): Promise<Buffer> {
  if (/^https:\/\//.test(source)) {
    const response = await fetch(new URL(name, source.endsWith("/") ? source : `${source}/`), { signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error(`could not download ${name} (${String(response.status)})`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw new Error(`${name} is larger than expected`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  if (/^[a-z]+:\/\//i.test(source)) throw new Error("updates come over https or from a folder");
  const path = join(source, name);
  if (statSync(path).size > limit) throw new Error(`${name} is larger than expected`);
  return readFileSync(path);
}

/** Points `current` at a version in one rename, so the service never sees a half-switched install. */
function point(p: Paths, version: string): void {
  const next = join(p.program, "current.new");
  rmSync(next, { force: true });
  symlinkSync(join("versions", version), next);
  renameSync(next, join(p.program, "current"));
}

function unpack(p: Paths, version: string, archive: Buffer): string {
  const dir = join(p.program, "versions", version);
  const scratch = `${dir}.new`;
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true, mode: 0o755 });
  const file = join(scratch, "release.tar.gz");
  writeFileSync(file, archive);
  execFileSync("tar", ["-xzf", file, "-C", scratch, "--no-same-owner"]);
  rmSync(file);
  rmSync(dir, { recursive: true, force: true });
  renameSync(scratch, dir);
  return dir;
}

export type Outcome =
  | { result: "current" | "older" | "failed-before"; version: string }
  | { result: "waiting"; version: string; from: string }
  | { result: "installed"; version: string; previous: string | null }
  | { result: "rolled-back"; version: string; previous: string | null };

export interface UpdateOptions {
  source: string;
  /** The owner's own request: no waiting time, and a version that failed before is tried again. */
  now?: boolean;
  trust?: Trust;
  log?: (line: string) => void;
}

/** One install or update at a time: the daily timer and a person at the keyboard must not unpack over each other. */
export async function update(p: Paths, host: Host, options: UpdateOptions): Promise<Outcome> {
  mkdirSync(p.program, { recursive: true, mode: 0o755 });
  const lock = new DatabaseSync(join(p.program, "update.lock"));
  try {
    // The operating system drops this lock if the process dies, so a crash never leaves it held.
    try { lock.exec("BEGIN EXCLUSIVE"); } catch { throw new Error("another update is running"); }
    return await apply(p, host, options);
  } finally { lock.close(); }
}

async function apply(p: Paths, host: Host, options: UpdateOptions): Promise<Outcome> {
  const log = options.log ?? (() => undefined);
  const state = readState(p);
  const manifest: Manifest = verifyBeaconManifest((await fetchFile(options.source, MANIFEST_FILE, MANIFEST_LIMIT)).toString("utf8"),
    { now: host.now(), delegationFloor: state.delegationVersion || null, ...(options.trust ? { trust: options.trust } : {}) });
  const { version } = manifest;
  // Never backwards: an older signed release is refused whatever served it.
  if (state.version !== null && compareVersions(version, state.version) <= 0) return { result: compareVersions(version, state.version) === 0 ? "current" : "older", version };
  if (!options.now && state.version !== null) {
    if (state.failed.includes(version)) return { result: "failed-before", version };
    const from = Date.parse(manifest.releasedAt) + UPDATE_DELAY_MS;
    if (host.now() < from) return { result: "waiting", version, from: new Date(from).toISOString() };
  }
  const entry = manifest.files.find((f) => f.arch === host.arch);
  if (!entry) throw new Error(`release ${version} has no build for this processor (${host.arch})`);
  const archive = await fetchFile(options.source, entry.name, entry.bytes);
  checkArtifact(archive, entry);
  const dir = unpack(p, version, archive);
  const previous = state.version;
  const fail = (): Outcome => {
    writeState(p, { ...state, failed: [...new Set([...state.failed, version])] });
    return { result: "rolled-back", version, previous };
  };
  if (!await host.selfTest(dir)) {
    rmSync(dir, { recursive: true, force: true });
    log(`${version} did not pass its own start-up check; keeping ${previous ?? "nothing"}`);
    return fail();
  }
  if (previous !== null) await backupData(p, host.now(), log);
  point(p, version);
  await host.restart();
  if (!await host.healthy()) {
    log(`${version} did not answer after the switch`);
    if (previous !== null) {
      point(p, previous);
      await host.restart();
      if (!await host.healthy()) log(`${previous} does not answer either; check: journalctl -u om-beacon`);
    }
    return fail();
  }
  writeState(p, { ...state, version, delegationVersion: manifest.delegationVersion, failed: state.failed.filter((v) => v !== version) });
  // The running version and the one before it stay; older ones go.
  for (const name of readdirSync(join(p.program, "versions"))) {
    if (name !== version && name !== previous) rmSync(join(p.program, "versions", name), { recursive: true, force: true });
  }
  return { result: "installed", version, previous };
}

const stamp = (now: number): string => new Date(now).toISOString().replace(/[:.]/g, "-");

/**
 * Copies every database of the running Beacon with SQLite's online backup, checks each copy, and keeps the newest few. Sources are opened
 * read-only, so this never leaves a file the service cannot write. `home.sqlite` is the running server's lock and holds no data.
 */
export async function backupData(p: Paths, now: number, log: (line: string) => void = () => undefined, keep = BACKUPS_KEPT): Promise<string | null> {
  if (keep <= 0 || !existsSync(p.data)) return null;
  mkdirSync(p.backups, { recursive: true, mode: 0o700 });
  const target = join(p.backups, stamp(now));
  mkdirSync(`${target}.new`, { recursive: true, mode: 0o700 });
  let skipped = 0;
  for (const name of readdirSync(p.data)) {
    if (!name.endsWith(".sqlite") || name === "home.sqlite") continue;
    const copy = join(`${target}.new`, name);
    try {
      const db = new DatabaseSync(join(p.data, name), { readOnly: true, timeout: 5000 });
      try { await backup(db, copy); } finally { db.close(); }
      const check = new DatabaseSync(copy);
      try {
        if (check.prepare("PRAGMA quick_check").get()?.["quick_check"] !== "ok") throw new Error("damaged");
      } finally { check.close(); }
    } catch {
      // A resource that expired while we copied, or a damaged file: say so and keep the rest.
      rmSync(copy, { force: true });
      skipped++;
    }
  }
  renameSync(`${target}.new`, target);
  if (skipped > 0) log(`backup: ${String(skipped)} database(s) could not be copied`);
  const all = readdirSync(p.backups).filter((n) => !n.endsWith(".new")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(p.backups, old), { recursive: true, force: true });
  return target;
}
