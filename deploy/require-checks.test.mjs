// SPDX-License-Identifier: MPL-2.0
// node --test deploy/require-checks.test.mjs   (no network: the whole-script tests use a stand-in for `gh`)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHECKS, iosCouldNotRun, passedChecks, sameCode } from "./require-checks.mjs";

const gate = fileURLToPath(new URL("./require-checks.mjs", import.meta.url));
const job = (name, conclusion = "success", steps = []) => ({ name, conclusion, steps: steps.map(([n, c]) => ({ name: n, conclusion: c })) });
const run = (workflow, extra = {}) => ({ path: `.github/workflows/${workflow}`, ...extra });
const build = (prefix = "") => job(`${prefix}build`, "success", [["Development web bundle from this commit", "success"]]);
const phones = (prefix = "", step = "success") => job(`${prefix}testlab`, "success", [["Robo test on three phones", step]]);

const verify = () => ({ run: run("verify.yml"), jobs: ["changed", "design", "core", "web"].map((n) => job(n)) });
const nightly = () => ({
  run: run("nightly.yml"),
  jobs: [
    job("changed"),
    ...["browser / core base", "browser / bundles", "browser / chromium 1/4", "browser / webkit 4/4"].map((n) => job(n)),
    build("android / "),
    job("android / emulator"),
    phones("android / "),
    ...["ios / bundle", "ios / small iPhone", "ios / large iPhone"].map((n) => job(n)),
  ],
});
const ids = (...runs) => [...passedChecks(runs)].sort();
const everything = CHECKS.map((c) => c.id).sort();

test("a nightly and a verify together pass everything", () => {
  assert.deepEqual(ids(nightly(), verify()), everything);
  assert.deepEqual(ids(nightly()), everything.filter((id) => id !== "verify"));
});

test("a nightly that was skipped as unchanged passes nothing", () => {
  const jobs = ["changed", "browser", "android", "ios"].map((n, i) => job(n, i === 0 ? "success" : "skipped"));
  assert.deepEqual(ids({ run: run("nightly.yml"), jobs }), []);
  assert.deepEqual(ids({ run: run("verify.yml"), jobs: ["changed", "design", "core", "web"].map((n, i) => job(n, i ? "skipped" : "success")) }), []);
});

test("a partial run does not count", () => {
  // The push build of the Android app: emulator and phones skipped.
  assert.deepEqual(ids({ run: run("android.yml"), jobs: [build(), job("emulator", "skipped"), job("testlab", "skipped")] }), []);
  // Phones job green while its test step was skipped (Test Lab not set up).
  assert.deepEqual(ids({ run: run("android.yml"), jobs: [build(), job("emulator"), phones("", "skipped")] }), ["android"]);
  // A build from a release zip given by hand does not test this commit.
  const zip = job("build", "success", [["Development web bundle from this commit", "skipped"]]);
  assert.deepEqual(ids({ run: run("android.yml"), jobs: [zip, job("emulator"), phones()] }), []);
  // One browser shard failed, or the shards never started.
  assert.deepEqual(ids({ run: run("browser-tests.yml"), jobs: [job("bundles"), job("chromium 1/4"), job("webkit 2/4", "failure")] }), []);
  assert.deepEqual(ids({ run: run("browser-tests.yml"), jobs: [job("core base"), job("bundles", "cancelled"), job("test", "skipped")] }), []);
  assert.deepEqual(ids({ run: run("ios-simulator.yml"), jobs: [job("bundle"), job("small iPhone"), job("large iPhone", null)] }), []);
  // A job of the same name in another workflow is not that check.
  assert.deepEqual(ids({ run: run("browser-tests.yml"), jobs: ["design", "core", "web"].map((n) => job(n)) }), []);
});

// iPhone jobs as GitHub lists them: one it found no Mac for has no runner and no steps, and a note that says so.
const noMac = (name, noRunner = true) => ({ ...job(name, "cancelled"), id: 900, runner_id: 0, noRunner });
const ranAndFailed = (name, conclusion = "failure") => ({ ...job(name, conclusion, [["Check the app in Safari", conclusion]]), runner_id: 7 });
const iosRun = (...jobs) => ({ run: run("ios-simulator.yml", { status: "completed" }), jobs: [job("bundle"), ...jobs] });

test("an iPhone check that got no Mac does not hold a release", () => {
  assert.equal(iosCouldNotRun([iosRun(noMac("small iPhone"), job("large iPhone"))]), true);
  assert.equal(iosCouldNotRun([iosRun(noMac("small iPhone"), noMac("large iPhone"))]), true);
});

test("an iPhone check that ran and did not pass still holds it, whatever came after", () => {
  assert.equal(iosCouldNotRun([iosRun(ranAndFailed("small iPhone"), noMac("large iPhone"))]), false);
  // Timed out on a Mac (GitHub calls that cancelled), then no Mac on the next try.
  assert.equal(iosCouldNotRun([iosRun(ranAndFailed("small iPhone", "cancelled")), iosRun(noMac("small iPhone"))]), false);
  // The bundle it tests did not build.
  const broken = { run: run("ios-simulator.yml", { status: "completed" }), jobs: [ranAndFailed("bundle"), job("small iPhone", "skipped")] };
  assert.equal(iosCouldNotRun([broken, iosRun(noMac("small iPhone"))]), false);
});

test("only GitHub's no-Mac note excuses it, and only once nothing is under way", () => {
  assert.equal(iosCouldNotRun([]), false);
  assert.equal(iosCouldNotRun([iosRun(noMac("small iPhone", false))]), false); // cancelled while waiting, for another reason
  assert.equal(iosCouldNotRun([iosRun(job("small iPhone", "skipped"))]), false);
  const waiting = { run: run("ios-simulator.yml", { status: "queued" }), jobs: [job("bundle", null)] };
  assert.equal(iosCouldNotRun([iosRun(noMac("small iPhone")), waiting]), false);
});

// A throwaway repository: one code commit, then a release-log-only commit.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "om-gate-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const commit = (path, text) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", text);
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "-q");
  const code = commit("app.js", "one");
  const log = commit("deploy/release-log/digests.jsonl", "line");
  return { dir, git, commit, code, log };
}

test("only release-log lines on top of a commit leave it the same code", () => {
  const r = repo();
  try {
    assert.deepEqual(sameCode(r.log, r.git), [r.log, r.code]);
    const next = r.commit("app.js", "two");
    assert.deepEqual(sameCode(next, r.git), [next]);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

// The whole script against a stand-in `gh`: `state` holds main's newest commit and the runs GitHub would list; starting a workflow
// adds a run that ends as `state.outcome` says. Every call is recorded.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
let out = {};
const url = args.find((a) => a.startsWith("repos/")) ?? "";
if (args[0] === "workflow") {
  const workflow = args[2], sha = state.sha;
  const id = state.runs.length + 1;
  state.runs.push({ id, sha, run: { id, path: ".github/workflows/" + workflow, event: "workflow_dispatch", status: "completed", created_at: new Date().toISOString(), head_repository: { full_name: "o/r" } }, jobs: state.outcome[workflow] });
} else if (url.includes("/actions/runs?")) {
  const sha = url.match(/head_sha=([0-9a-f]+)/)[1];
  const found = state.runs.filter((r) => r.sha === sha).map((r) => r.run);
  out = { total_count: found.length, workflow_runs: found };
} else if (url.endsWith("/annotations")) {
  out = [{ message: "The job was not acquired by Runner of type hosted even after multiple attempts" }];
} else if (url.includes("/jobs?")) {
  out = { jobs: state.runs.find((r) => String(r.id) === url.match(/runs\\/(\\d+)\\/jobs/)[1]).jobs };
} else if (url.endsWith("/branches/main")) {
  out = { commit: { sha: state.head } };
}
fs.writeFileSync(file, JSON.stringify(state));
process.stdout.write(JSON.stringify(out));
`;

const outcome = () => ({
  "verify.yml": verify().jobs,
  "browser-tests.yml": [job("bundles"), job("chromium 1/4")],
  "android.yml": [build(), job("emulator"), phones()],
  "ios-simulator.yml": [job("bundle"), job("small iPhone")],
});

function release({ head, runs = [], fails = {}, args = [] }) {
  const r = repo();
  const bin = join(r.dir, "..", `${r.dir.split("/").pop()}-bin`);
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const stateFile = join(bin, "state.json");
  const state = { sha: r.code, head: head ?? r.code, outcome: { ...outcome(), ...fails }, calls: [], runs: runs.map((x, i) => ({ id: i + 1, sha: r.code, run: { ...x.run, id: i + 1, event: "workflow_dispatch", status: "completed", created_at: "2026-01-01T00:00:00Z", head_repository: { full_name: "o/r" } }, jobs: x.jobs })) };
  writeFileSync(stateFile, JSON.stringify(state));
  // The script polls once a minute; the preload makes that minute pass at once.
  writeFileSync(join(bin, "fast.mjs"), "const real = setTimeout; globalThis.setTimeout = (f) => real(f, 1);\n");
  const done = spawnSync(process.execPath, ["--import", join(bin, "fast.mjs"), gate, r.code, "--checkout", r.dir, "--repo", "o/r", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_GH_STATE: stateFile },
  });
  const calls = JSON.parse(readFileSync(stateFile, "utf8")).calls;
  rmSync(r.dir, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
  const started = calls.filter((c) => c.startsWith("workflow run")).map((c) => c.split(" ")[2]).sort();
  return { status: done.status, out: done.stdout + done.stderr, calls, started, code: r.code };
}

test("a commit that passed is released without running anything", () => {
  const done = release({ runs: [nightly(), verify()] });
  assert.equal(done.status, 0, done.out);
  assert.deepEqual(done.started, []);
});

test("checks that have not run are started, and only those", () => {
  const done = release({ runs: [verify()] });
  assert.equal(done.status, 0, done.out);
  assert.deepEqual(done.started, ["android.yml", "browser-tests.yml", "ios-simulator.yml"]);
});

test("a check that fails stops the release after one try", () => {
  const done = release({ runs: [nightly()], fails: { "verify.yml": [job("design", "failure"), job("core"), job("web")] } });
  assert.equal(done.status, 1, done.out);
  assert.deepEqual(done.started, ["verify.yml"]);
  assert.match(done.out, /failed or was cancelled/);
});

test("a release goes on when GitHub has no Mac for the iPhone check, and says so", () => {
  const stuck = [job("bundle"), { ...job("small iPhone", "cancelled"), id: 900, runner_id: 0 }, job("large iPhone")];
  const done = release({ runs: [verify()], fails: { "ios-simulator.yml": stuck } });
  assert.equal(done.status, 0, done.out);
  assert.match(done.out, /not run\s+iOS Simulator/);
});

test("--no-run starts nothing", () => {
  const done = release({ args: ["--no-run"] });
  assert.equal(done.status, 1, done.out);
  assert.deepEqual(done.started, []);
});

test("an older commit without a phone run is stopped: phones are tested only on main's newest", () => {
  const done = release({ head: "f".repeat(40), runs: [verify()] });
  assert.equal(done.status, 1, done.out);
  assert.deepEqual(done.started, []);
  assert.match(done.out, /newest commit of main/);
});

test("an older commit with a phone run is checked on a temporary branch, which is removed", () => {
  const phoneRun = { run: run("android.yml"), jobs: [build(), job("emulator"), phones()] };
  const done = release({ head: "f".repeat(40), runs: [phoneRun] });
  assert.equal(done.status, 0, done.out);
  const branch = `release-checks/${done.code.slice(0, 12)}`;
  assert.deepEqual(done.started, ["browser-tests.yml", "ios-simulator.yml", "verify.yml"]);
  assert.ok(done.calls.some((c) => c.includes(`-f ref=refs/heads/${branch}`)), done.calls.join("\n"));
  assert.ok(done.calls.some((c) => c === `api -X DELETE repos/o/r/git/refs/heads/${branch}`), done.calls.join("\n"));
});
