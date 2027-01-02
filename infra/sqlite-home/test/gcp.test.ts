// SPDX-License-Identifier: AGPL-3.0-or-later
// The guided Google Cloud setup (gcp.sh) against a stand-in for gcloud and DNS: nothing is created without a yes, a second run keeps what
// exists, and deleting removes what costs money. It has not been run against Google Cloud.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = new URL("../gcp.sh", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "om-beacon-gcp-test-"));
const bin = join(tmp, "bin");
const log = join(tmp, "calls");

beforeAll(() => {
  mkdirSync(bin);
  // "describe" succeeds for what an earlier "create" made.
  writeFileSync(join(bin, "gcloud"), `#!/bin/sh
echo "$*" >> "${log}"
state="${tmp}/made-$2"
case "$*" in
  "config get-value project") echo test-project ;;
  *" create "*) touch "$state" ;;
  *" delete "*) rm -f "$state" ;;
  *"--format=value(address)"*) echo 203.0.113.7 ;;
  *" describe "*) [ -f "$state" ] || exit 1 ;;
esac
`);
  writeFileSync(join(bin, "getent"), '#!/bin/sh\necho "203.0.113.7 STREAM beacon.example.org"\n');
  for (const f of ["gcloud", "getent"]) chmodSync(join(bin, f), 0o755);
});
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

function run(args: string[], input = "") {
  writeFileSync(log, "");
  const r = spawnSync("bash", [script, ...args], { encoding: "utf8", input, env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, OM_BEACON_DNS_WAIT: "0" } });
  return { status: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, "utf8") };
}
const args = ["--domain", "beacon.example.org", "--setup-value", "a".repeat(64)];

describe("guided Google Cloud setup", () => {
  it("creates nothing without a yes, and says the price", () => {
    const r = run(args, "no\n");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("NOT free");
    expect(r.calls).not.toContain(" create ");
  });

  it("creates the machine once, installs the signed release and checks it", () => {
    const first = run([...args, "--yes"]);
    expect(first.status).toBe(0);
    for (const made of ["addresses create", "instances create", "firewall-rules create"]) expect(first.calls).toContain(made);
    expect(first.calls).toContain("releases/download/beacon-stable/install.sh");
    expect(first.calls).toContain("sudo om-beacon check");
    const again = run([...args, "--yes"]);
    expect(again.status).toBe(0);
    expect(again.calls).not.toContain(" create ");
  });

  it("refuses bad input before touching anything, and removes what it made", () => {
    for (const bad of [["--domain", "x; rm -rf /"], [...args, "--region", "europe-west1"], ["--domain", "beacon.example.org", "--setup-value", "'"]]) {
      expect(run([...bad, "--yes"]).calls).not.toContain("compute");
    }
    const gone = run(["--delete"]);
    expect(gone.status).toBe(0);
    for (const removed of ["instances delete", "addresses delete", "firewall-rules delete"]) expect(gone.calls).toContain(removed);
  });
});
