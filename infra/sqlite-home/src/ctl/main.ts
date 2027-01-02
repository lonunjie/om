// SPDX-License-Identifier: AGPL-3.0-or-later
// `om-beacon`, the one command a Beacon owner has (ADR-0477). Runs as root; the Beacon itself never does.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, chownSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate, passed, render, type Facts } from "./check";
import { backupData, readState, update, writeState, type Host, type Outcome, type Paths } from "./update";
import { aptPeriodic, aptReboot, caddyfile, envFile, replaceableCaddyfile, units } from "./system";

// eslint-disable-next-line no-restricted-syntax -- where this project publishes signed Beacon releases; whatever serves them, only signed ones install
export const DEFAULT_SOURCE = "https://github.com/lonunjie/om/releases/download/beacon-stable/";
const paths: Paths = { program: "/opt/om-beacon", data: "/var/lib/om-beacon", backups: "/var/backups/om-beacon" };
const ENV_FILE = "/etc/om-beacon/beacon.env";

const say = (line: string): void => { process.stdout.write(`${line}\n`); };
const run = (command: string, ...args: string[]): void => { execFileSync(command, args, { stdio: "inherit" }); };

function settings(): Record<string, string> {
  if (!existsSync(ENV_FILE)) return {};
  return Object.fromEntries(readFileSync(ENV_FILE, "utf8").split("\n").flatMap((line) => {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    return m?.[1] ? [[m[1], m[2] ?? ""]] : [];
  }));
}

async function answers(port: number, tries: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      // eslint-disable-next-line no-restricted-syntax -- the local listener on this machine
      const r = await fetch(`http://127.0.0.1:${String(port)}/.well-known/om-provider-capabilities`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => { resolve(typeof a === "object" && a ? a.port : 0); });
    });
  });
}

const host: Host = {
  arch: process.arch === "arm64" ? "arm64" : "x64",
  now: () => Date.now(),
  async selfTest(dir) {
    const scratch = mkdtempSync(join(tmpdir(), "om-beacon-check-"));
    const port = await freePort();
    const child = spawn(join(dir, "node"), [join(dir, "beacon.mjs")], { env: { OM_DATA_DIR: scratch, OM_PORT: String(port) }, stdio: "ignore" });
    try { return await answers(port, 40); } finally {
      child.kill("SIGKILL");
      rmSync(scratch, { recursive: true, force: true });
    }
  },
  restart() {
    spawnSync("systemctl", ["reset-failed", "om-beacon.service"]);
    // A start that fails is found by healthy(), which is what decides a rollback.
    spawnSync("systemctl", ["restart", "om-beacon.service"], { stdio: "inherit" });
    return Promise.resolve();
  },
  async healthy() {
    if (!await answers(Number(settings()["OM_PORT"] ?? "8787"), 60)) return false;
    return spawnSync("systemctl", ["is-active", "--quiet", "om-beacon.service"]).status === 0;
  },
};

function describe(o: Outcome): string {
  switch (o.result) {
    case "installed": return `OM Beacon ${o.version} is installed and answering.`;
    case "current": return `Already up to date (${o.version}).`;
    case "older": return `The update source offers ${o.version}, older than what is installed. Ignored.`;
    case "waiting": return `${o.version} is published and will install after ${o.from}. To install it now: sudo om-beacon update`;
    case "failed-before": return `${o.version} failed here before and is skipped. To try again: sudo om-beacon update`;
    case "rolled-back": return `${o.version} did not work here. ${o.previous === null ? "Nothing was installed." : `Still running ${o.previous}.`}`;
  }
}

const HEX_LIST = /^[0-9a-f]{64}(,[0-9a-f]{64})*$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

interface InstallArgs { domain: string; admission: string; source: string; port: number; reboot: boolean; caddy: boolean }

export function parseInstall(args: string[]): InstallArgs {
  const value = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const old = settings();
  const domain = (value("--domain") ?? old["OM_BEACON_DOMAIN"] ?? "").toLowerCase();
  const admission = (value("--setup-value") ?? old["OM_ADMISSION"] ?? "").toLowerCase();
  const port = Number(value("--port") ?? old["OM_PORT"] ?? "8787");
  if (!DOMAIN.test(domain)) throw new Error("Give the domain name that points to this machine: --domain beacon.example.org");
  if (admission !== "" && !HEX_LIST.test(admission)) throw new Error("The setup value is the 64-character code OM shows. Check --setup-value.");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--port must be between 1024 and 65535");
  return { domain, admission, port, source: value("--from") ?? old["OM_BEACON_SOURCE"] ?? DEFAULT_SOURCE, reboot: !args.includes("--no-reboot"), caddy: !args.includes("--no-caddy") };
}

function write(path: string, text: string, mode = 0o644): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
}

async function install(args: string[]): Promise<void> {
  const a = parseInstall(args);
  // A --from folder installs this time; later updates still come from the published address.
  const lasting = /^https:\/\//.test(a.source) ? a.source : DEFAULT_SOURCE;
  write(ENV_FILE, envFile(a.admission, a.port, a.domain, lasting), 0o600);
  for (const [name, text] of Object.entries(units)) write(join("/etc/systemd/system", name), text);
  write("/usr/local/bin/om-beacon", '#!/bin/sh\nexec /opt/om-beacon/current/node /opt/om-beacon/current/ctl.mjs "$@"\n', 0o755);
  run("systemctl", "daemon-reload");
  run("systemctl", "enable", "om-beacon.service");
  const outcome = await update(paths, host, { source: a.source, now: true, log: say });
  say(describe(outcome));
  if (outcome.result === "rolled-back") throw new Error("The Beacon did not start. See: journalctl -u om-beacon");
  if (outcome.result !== "installed") await host.restart();
  run("systemctl", "enable", "--now", "om-beacon-update.timer", "om-beacon-backup.timer");
  write("/etc/apt/apt.conf.d/20auto-upgrades", aptPeriodic);
  if (a.reboot) write("/etc/apt/apt.conf.d/52om-beacon-reboot", aptReboot);
  if (a.caddy) {
    const file = "/etc/caddy/Caddyfile";
    if (!existsSync(file) || replaceableCaddyfile(readFileSync(file, "utf8"))) {
      write(file, caddyfile(a.domain, a.port));
      run("systemctl", "enable", "caddy");
      run("systemctl", "restart", "caddy");
    } else {
      say(`\nThis machine already has a Caddy configuration, so it was left alone. Add this block to ${file} and run 'systemctl reload caddy':\n\n${caddyfile(a.domain, a.port)}`);
    }
    if (spawnSync("ufw", ["status"], { encoding: "utf8" }).stdout.startsWith("Status: active")) for (const p of ["80/tcp", "443/tcp"]) run("ufw", "allow", p);
  }
  // A first backup now, so a fresh install has one and the check below it is honest.
  await backupData(paths, Date.now(), say);
  await show(a.caddy);
  say("\nTo check everything at any time: sudo om-beacon check");
}

async function show(checkPublic: boolean): Promise<void> {
  const s = settings();
  // eslint-disable-next-line no-restricted-syntax -- the owner's own domain
  const address = `https://${s["OM_BEACON_DOMAIN"] ?? ""}`;
  if (checkPublic) {
    let reachable = false;
    for (let i = 0; i < 30 && !reachable; i++) {
      try { reachable = (await fetch(`${address}/.well-known/om-provider-capabilities`, { signal: AbortSignal.timeout(5000) })).ok; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    }
    if (!reachable) say(`\n${address} does not answer yet. Check that the name points to this machine and that ports 80 and 443 are open (your provider's firewall too). Then: sudo om-beacon status`);
  }
  say(`\nPaste this into OM as your Beacon's address:\n\n    ${address}\n`);
  spawnSync("qrencode", ["-t", "ANSIUTF8", address], { stdio: "inherit" });
  if (!s["OM_ADMISSION"]) say("One step left: OM shows a setup value on the same screen. Give it to this Beacon with:\n\n    sudo om-beacon setup-value <value>\n");
}

async function httpsAnswers(domain: string): Promise<boolean> {
  try {
    // eslint-disable-next-line no-restricted-syntax -- the owner's own domain
    return (await fetch(`https://${domain}/.well-known/om-provider-capabilities`, { signal: AbortSignal.timeout(10_000) })).ok;
  } catch { return false; }
}

const systemd = (...args: string[]): boolean => spawnSync("systemctl", [...args]).status === 0;

async function gather(local: boolean): Promise<Facts> {
  const s = settings();
  const state = readState(paths);
  const backups = existsSync(paths.backups) ? readdirSync(paths.backups).filter((n) => !n.endsWith(".new")).sort() : [];
  const newest = backups.at(-1);
  const disk = existsSync(paths.program) ? statfsSync(paths.program) : null;
  return {
    installed: state.version,
    running: systemd("is-active", "--quiet", "om-beacon.service"),
    answers: await answers(Number(s["OM_PORT"] ?? "8787"), 4),
    setupValueSet: (s["OM_ADMISSION"] ?? "") !== "",
    domain: s["OM_BEACON_DOMAIN"] ?? "",
    https: local ? null : await httpsAnswers(s["OM_BEACON_DOMAIN"] ?? ""),
    updateTimer: systemd("is-enabled", "--quiet", "om-beacon-update.timer") && systemd("is-active", "--quiet", "om-beacon-update.timer"),
    backupTimer: systemd("is-enabled", "--quiet", "om-beacon-backup.timer") && systemd("is-active", "--quiet", "om-beacon-backup.timer"),
    backupAge: newest === undefined ? null : Date.now() - statSync(join(paths.backups, newest)).mtimeMs,
    autoUpdates: state.auto,
    osUpdates: existsSync("/usr/bin/unattended-upgrade") && existsSync("/etc/apt/apt.conf.d/20auto-upgrades"),
    failedReleases: state.failed,
    freeDiskBytes: disk === null ? null : disk.bavail * disk.bsize,
  };
}

/** Puts a backup back: the service stops, the current data is set aside next to it, and the copies take its place. */
function restore(name: string): void {
  const from = join(paths.backups, name);
  if (!/^[0-9TZ-]+$/.test(name) || !existsSync(from)) throw new Error(`No such backup. Choose one of: ${existsSync(paths.backups) ? readdirSync(paths.backups).join(", ") : "none yet"}`);
  run("systemctl", "stop", "om-beacon.service");
  const owner = statSync(paths.data);
  for (const file of readdirSync(paths.data)) rmSync(join(paths.data, file), { recursive: true, force: true });
  for (const file of readdirSync(from)) {
    copyFileSync(join(from, file), join(paths.data, file));
    chownSync(join(paths.data, file), owner.uid, owner.gid);
  }
  run("systemctl", "start", "om-beacon.service");
  say(`Restored ${name}. Messages that arrived after that backup are not in it.`);
}

const USAGE = `om-beacon status              what is installed and whether it answers
om-beacon check               test that everything works and say what to fix
om-beacon update              install the newest signed release now
om-beacon auto on|off         automatic updates (on by default, 7 days after a release)
om-beacon setup-value <value> set the value OM shows for your Beacon
om-beacon show                the address to paste into OM, as text and QR code
om-beacon backup              back up now (also runs every day; 3 are kept)
om-beacon restore <backup>    put a backup back`;

export async function main(args: string[]): Promise<void> {
  const [command, argument] = args;
  if (command === undefined || command === "help" || command === "--help") { say(USAGE); return; }
  if (process.getuid?.() !== 0) throw new Error("Run this with sudo.");
  switch (command) {
    case "install": await install(args.slice(1)); return;
    case "update": {
      const auto = argument === "--auto";
      if (auto && !readState(paths).auto) { say("Automatic updates are off."); return; }
      const outcome = await update(paths, host, { source: settings()["OM_BEACON_SOURCE"] ?? DEFAULT_SOURCE, now: !auto, log: say });
      say(describe(outcome));
      if (outcome.result === "rolled-back") process.exitCode = 1;
      return;
    }
    case "auto": {
      if (argument !== "on" && argument !== "off") throw new Error("om-beacon auto on|off");
      writeState(paths, { ...readState(paths), auto: argument === "on" });
      say(`Automatic updates are ${argument}.`);
      return;
    }
    case "setup-value": {
      const s = settings();
      const value = (argument ?? "").toLowerCase();
      if (!HEX_LIST.test(value)) throw new Error("The setup value is the 64-character code OM shows.");
      write(ENV_FILE, envFile(value, Number(s["OM_PORT"] ?? "8787"), s["OM_BEACON_DOMAIN"] ?? "", s["OM_BEACON_SOURCE"] ?? DEFAULT_SOURCE), 0o600);
      await host.restart();
      say(await host.healthy() ? "Set. Your Beacon is ready." : "Set, but the Beacon does not answer. See: journalctl -u om-beacon");
      return;
    }
    case "backup": say(`Backup: ${await backupData(paths, Date.now(), say) ?? "nothing to back up"}`); return;
    case "check": {
      const lines = evaluate(await gather(argument === "--local"));
      say(render(lines));
      if (!passed(lines)) process.exitCode = 1;
      return;
    }
    case "restore": restore(argument ?? ""); return;
    case "show": await show(false); return;
    case "status": {
      const state = readState(paths);
      say(`version: ${state.version ?? "not installed"}\nanswering: ${await host.healthy() ? "yes" : "no"}\nautomatic updates: ${state.auto ? "on" : "off"}\nbackups: ${existsSync(paths.backups) ? String(readdirSync(paths.backups).length) : "0"}`);
      if (state.failed.length > 0) say(`releases that failed here: ${state.failed.join(", ")}`);
      return;
    }
    default: throw new Error(USAGE);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`om-beacon: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  });
}
