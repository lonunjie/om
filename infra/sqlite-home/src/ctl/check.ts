// SPDX-License-Identifier: AGPL-3.0-or-later
// `om-beacon check`: one command that says whether the Beacon works, and for each thing that does not, what to do. It changes nothing.

export interface Facts {
  installed: string | null;
  running: boolean;
  /** The local listener answers and lists its features. */
  answers: boolean;
  setupValueSet: boolean;
  domain: string;
  /** null when not asked (`--local`). */
  https: boolean | null;
  updateTimer: boolean;
  backupTimer: boolean;
  /** Milliseconds since the newest backup, or null when there is none. */
  backupAge: number | null;
  autoUpdates: boolean;
  osUpdates: boolean;
  failedReleases: string[];
  freeDiskBytes: number | null;
}

export interface Line { level: "ok" | "warn" | "FAIL"; text: string; fix?: string }

const DAY = 86_400_000;

export function evaluate(f: Facts): Line[] {
  const line = (good: boolean, text: string, fix: string, level: "warn" | "FAIL" = "FAIL"): Line => (good ? { level: "ok", text } : { level, text, fix });
  return [
    line(f.installed !== null, `Beacon installed${f.installed === null ? "" : ` (${f.installed})`}`, "run the installer (README: Install on a Debian or Ubuntu server)"),
    line(f.running, "service running", "sudo systemctl restart om-beacon; then: journalctl -u om-beacon -n 50"),
    line(f.answers, "answers on this machine", "journalctl -u om-beacon -n 50"),
    line(f.setupValueSet, "setup value set", "sudo om-beacon setup-value <the value OM shows>"),
    ...(f.https === null ? [] : [line(f.https, `HTTPS works at ${f.domain}`,
      `point ${f.domain} at this machine's public address, open ports 80 and 443 (provider firewall too), then: sudo systemctl restart caddy; journalctl -u caddy -n 50`)]),
    line(f.updateTimer, "daily update check scheduled", "sudo systemctl enable --now om-beacon-update.timer"),
    line(f.backupTimer, "daily backup scheduled", "sudo systemctl enable --now om-beacon-backup.timer"),
    line(f.backupAge !== null && f.backupAge < 2 * DAY, "backup from the last two days", "sudo om-beacon backup; then: journalctl -u om-beacon-backup -n 50"),
    line(f.autoUpdates, "automatic updates on", "sudo om-beacon auto on (or update by hand: sudo om-beacon update)", "warn"),
    line(f.osUpdates, "operating-system security updates on", "sudo apt-get install unattended-upgrades; then run the installer again"),
    line(f.failedReleases.length === 0, f.failedReleases.length === 0 ? "no release has failed here" : `releases that failed here: ${f.failedReleases.join(", ")}`,
      "sudo om-beacon update tries again; report it if it fails twice", "warn"),
    line(f.freeDiskBytes === null || f.freeDiskBytes > 1_000_000_000, "more than 1 GB of disk free", "free some disk space: df -h", "warn"),
  ];
}

export const passed = (lines: Line[]): boolean => lines.every((l) => l.level !== "FAIL");

export const render = (lines: Line[]): string => [
  ...lines.map((l) => `${l.level.padEnd(4)}  ${l.text}${l.fix === undefined ? "" : `\n      fix: ${l.fix}`}`),
  passed(lines) ? "\nAll checks passed. The last proof is in OM: add this Beacon and send a message." : "\nSome checks failed. Fix them from the top, then run the check again.",
].join("\n");
