#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Stops a release unless the exact commit being released has passed its checks, and runs them first where they have not run.
// release-sign-and-stage.sh, android-release.sh and the GitHub Android release call it. No dependencies; needs `git` and `gh`.
//
//   node deploy/require-checks.mjs [<commit>] [--no-run] [--repo owner/name] [--checkout folder] [--wait-minutes N]
//
// Five checks must each have passed on GitHub for that commit, in whichever run: the full verify, the browser suite, the Android
// emulator, the real phones in Firebase Test Lab and the iOS Simulator. A skipped job, a skipped test step or a run that only
// built something does not count, so a passed run is reused and nothing runs twice (Test Lab has 5 free phone runs a day).
// One exception to "exact": a commit that only adds release-log lines (release-sign-and-stage.sh makes one after signing) is the
// same code as the commit under it. There is no flag to release without the checks.
// Lenient on one point while no iOS app is released (operator, 2026-12-30): an iOS Simulator check that GitHub could not run,
// because it gave the job no Mac, does not hold a release. One that ran and did not pass still does (the web app runs on iPhones).
//   --no-run   only look: start nothing and wait for nothing (exit 1 if a check has not passed).
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEV_BUNDLE = "Development web bundle from this commit";
const PHONES = "Robo test on three phones";

const passed = (job) => job.conclusion === "success";
const stepPassed = (job, name) => (job.steps ?? []).some((s) => s.name === name && s.conclusion === "success");
const all = (...found) => found.every((list) => list.length > 0 && list.every(passed));
const named = (jobs, test) => jobs.filter((j) => test(j.name));
// The Android build job must have packaged this commit, not a release zip given by hand.
const ownBuild = (jobs) => all(named(jobs, (n) => n === "build")) && named(jobs, (n) => n === "build").every((j) => stepPassed(j, DEV_BUNDLE));

// Each check: the workflow that runs it by hand, the job-name prefix it has inside nightly.yml, and what a pass looks like.
export const CHECKS = [
  {
    id: "verify", title: "full checks (verify)", workflow: "verify.yml", nightly: null,
    ok: (jobs) => all(named(jobs, (n) => n === "design"), named(jobs, (n) => n === "core"), named(jobs, (n) => n === "web")),
  },
  {
    id: "browser", title: "browser tests", workflow: "browser-tests.yml", nightly: "browser / ",
    ok: (jobs) => jobs.every(passed) && all(named(jobs, (n) => n === "bundles"), named(jobs, (n) => / \d+\/\d+$/.test(n))),
  },
  {
    id: "android", title: "Android emulator", workflow: "android.yml", nightly: "android / ",
    ok: (jobs) => ownBuild(jobs) && all(named(jobs, (n) => n === "emulator")),
  },
  {
    id: "testlab", title: "real phones (Test Lab)", workflow: "android.yml", nightly: "android / ",
    ok: (jobs) => ownBuild(jobs) && all(named(jobs, (n) => n === "testlab")) && named(jobs, (n) => n === "testlab").every((j) => stepPassed(j, PHONES)),
  },
  {
    id: "ios", title: "iOS Simulator", workflow: "ios-simulator.yml", nightly: "ios / ",
    ok: (jobs) => jobs.every(passed) && all(named(jobs, (n) => n === "bundle"), named(jobs, (n) => n.endsWith("iPhone"))),
  },
];

const file = (run) => String(run.path ?? "").split("@")[0].split("/").pop();
export const covers = (check, run) => file(run) === check.workflow || (check.nightly !== null && file(run) === "nightly.yml");

/** The jobs of one run that belong to one check, under their own names. */
export function jobsFor(check, run, jobs) {
  if (file(run) === check.workflow) return jobs;
  if (check.nightly === null || file(run) !== "nightly.yml") return [];
  return jobs.filter((j) => j.name.startsWith(check.nightly)).map((j) => ({ ...j, name: j.name.slice(check.nightly.length) }));
}

/** The ids of the checks that some run passed. `runs` is [{ run, jobs }]. */
export function passedChecks(runs) {
  return new Set(CHECKS.filter((c) => runs.some(({ run, jobs }) => covers(c, run) && c.ok(jobsFor(c, run, jobs)))).map((c) => c.id));
}

// A job that got a runner or ran a step. GitHub leaves both empty on a job it never found a Mac for.
const ran = (j) => j.runner_id > 0 || (j.steps ?? []).length > 0;
export const neverStarted = (j) => !ran(j) && j.conclusion !== null && j.conclusion !== "success" && j.conclusion !== "skipped";

/**
 * Whether the iOS Simulator check could not run at all: GitHub gave an iPhone job no Mac (`noRunner`, read from the job's own note),
 * nothing of the check is still under way, and no run or earlier attempt of it ran and did not pass. `runs` holds every attempt.
 */
export function iosCouldNotRun(runs) {
  const ios = CHECKS.find((c) => c.id === "ios");
  const covering = runs.filter(({ run }) => covers(ios, run)).map(({ run, jobs }) => ({ run, jobs: jobsFor(ios, run, jobs) }));
  if (covering.some(({ run, jobs }) => run.status !== "completed" && (jobs.length === 0 || jobs.some((j) => j.conclusion === null)))) return false;
  const jobs = covering.flatMap((r) => r.jobs);
  if (jobs.some((j) => ran(j) && j.conclusion !== "success" && j.conclusion !== "skipped")) return false;
  return jobs.some((j) => j.name.endsWith("iPhone") && j.noRunner === true);
}

/** The commit and every commit under it that differs only by release-log lines: all the same code. */
export function sameCode(commit, git) {
  const list = [commit];
  for (let at = commit; ; ) {
    const parents = git("rev-list", "--parents", "-n", "1", at).trim().split(" ").slice(1);
    if (parents.length !== 1) return list;
    const changed = git("diff", "--name-only", "--no-renames", parents[0], at).split("\n").filter(Boolean);
    if (changed.length === 0 || !changed.every((path) => path.startsWith("deploy/release-log/"))) return list;
    at = parents[0];
    list.push(at);
  }
}

// ---- everything below talks to git and GitHub -----------------------------------------------------------------------------

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (line) => console.log(line);

function gh(...args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}
const api = (path) => JSON.parse(gh("api", path));

// Runs that test a commit of this repository. A pull request run can carry a fork's workflow, so it never counts.
const COUNTED = new Set(["push", "schedule", "workflow_dispatch"]);

function runsFor(repo, commits) {
  const found = [];
  for (const sha of commits) {
    for (let page = 1; ; page++) {
      const { workflow_runs: runs, total_count: total } = api(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100&page=${page}`);
      found.push(...runs.filter((r) => COUNTED.has(r.event) && r.head_repository?.full_name === repo && CHECKS.some((c) => covers(c, r))));
      if (runs.length === 0 || page * 100 >= total) break;
    }
  }
  return found.map((run) => ({ run, jobs: jobsOf(repo, run, "latest") }));
}

function jobsOf(repo, run, filter) {
  const all = [];
  for (let page = 1; ; page++) {
    const { jobs, total_count: total } = api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=${filter}&per_page=100&page=${page}`);
    all.push(...jobs);
    if (jobs.length === 0 || page * 100 >= (total ?? 0)) return all;
  }
}

const NO_MAC = /not acquired by Runner/i;
const noMacJobs = new Map(); // job id -> GitHub's note says it got no runner

/** Every attempt of the runs that hold an iOS check, with the never-started jobs marked when GitHub says why. */
function iosAttempts(repo, runs) {
  const ios = CHECKS.find((c) => c.id === "ios");
  return runs
    .filter(({ run }) => covers(ios, run))
    .map(({ run }) => ({
      run,
      jobs: jobsOf(repo, run, "all").map((j) => {
        if (!neverStarted(j)) return j;
        if (!noMacJobs.has(j.id)) {
          try {
            noMacJobs.set(j.id, api(`repos/${repo}/check-runs/${j.id}/annotations`).some((a) => NO_MAC.test(a.message ?? "")));
          } catch {
            return j; // unreadable: it does not excuse anything
          }
        }
        return { ...j, noRunner: noMacJobs.get(j.id) };
      }),
    }));
}

async function main(argv) {
  const opts = { repo: "lonunjie/om", checkout: ".", wait: 180, run: true, commit: "HEAD" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-run") opts.run = false;
    else if (a === "--repo") opts.repo = argv[++i];
    else if (a === "--checkout") opts.checkout = argv[++i];
    else if (a === "--wait-minutes") opts.wait = Number(argv[++i]);
    else if (a.startsWith("-")) throw new Error(`unknown argument: ${a}`);
    else opts.commit = a;
  }
  const git = (...args) => execFileSync("git", ["-C", opts.checkout, ...args], { encoding: "utf8" });
  const commit = git("rev-parse", "--verify", `${opts.commit}^{commit}`).trim();
  const commits = sameCode(commit, git);
  say(`checks for commit ${commit}`);
  if (commits.length > 1) say(`(only release-log lines differ from ${commits.at(-1)}, so its checks count too)`);

  const started = new Map(); // workflow file -> when this script started it
  let branch = null;
  let errors = 0;
  let told = "";
  const deadline = Date.now() + opts.wait * 60_000;
  try {
    for (;;) {
      let runs;
      let noMac = false;
      try {
        runs = runsFor(opts.repo, commits);
        noMac = !passedChecks(runs).has("ios") && iosCouldNotRun(iosAttempts(opts.repo, runs));
        errors = 0;
      } catch (e) {
        if (!opts.run || ++errors >= 10) throw e;
        await sleep(60_000);
        continue;
      }
      const ok = passedChecks(runs);
      const excused = (c) => c.id === "ios" && noMac;
      const missing = CHECKS.filter((c) => !ok.has(c.id) && !excused(c));
      const word = (c) => (ok.has(c.id) ? "passed    " : excused(c) ? "not run   " : "NOT passed");
      const status = CHECKS.map((c) => `  ${word(c)}  ${c.title}${excused(c) ? " (GitHub had no free Mac; this one does not hold a release)" : ""}`).join("\n");
      if (status !== told) say((told = status));
      if (missing.length === 0) return 0;
      if (!opts.run) return stop(commit, "these checks have not passed for this commit");
      if (Date.now() > deadline) return stop(commit, `the checks did not finish within ${opts.wait} minutes; run this again to keep waiting`);

      // Wait for any run that is already under way for a missing check (a nightly, or one started here).
      const busy = missing.filter((c) => runs.some(({ run }) => run.status !== "completed" && covers(c, run)));
      const idle = missing.filter((c) => !busy.includes(c));
      const toStart = [];
      for (const check of idle) {
        const at = started.get(check.workflow);
        if (at === undefined) toStart.push(check);
        else if (runs.some(({ run }) => file(run) === check.workflow && run.event === "workflow_dispatch" && Date.parse(run.created_at) >= at - 60_000)) {
          return stop(commit, `${check.title} failed or was cancelled: https://github.com/${opts.repo}/actions/workflows/${check.workflow}`);
        } else if (Date.now() - at > 5 * 60_000) {
          return stop(commit, `${check.workflow} was started but no run for this commit appeared (did the branch move?)`);
        }
      }
      if (toStart.length > 0) {
        const head = api(`repos/${opts.repo}/branches/main`).commit.sha;
        let ref = "main";
        if (head !== commit) {
          if (missing.some((c) => c.id === "testlab")) {
            return stop(commit, `real phones are tested only on the newest commit of main (now ${head}); release that one, or one that already passed`);
          }
          if (branch === null) {
            branch = `release-checks/${commit.slice(0, 12)}`;
            try {
              gh("api", "-X", "POST", `repos/${opts.repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${commit}`);
            } catch (e) {
              if (api(`repos/${opts.repo}/git/ref/heads/${branch}`).object.sha !== commit) throw e;
            }
          }
          ref = branch;
        }
        for (const workflow of new Set(toStart.map((c) => c.workflow))) {
          say(`starting ${workflow} on ${ref}`);
          const at = Date.now();
          gh("workflow", "run", workflow, "--repo", opts.repo, "--ref", ref);
          started.set(workflow, at);
        }
      }
      await sleep(60_000);
    }
  } finally {
    if (branch !== null) {
      try {
        gh("api", "-X", "DELETE", `repos/${opts.repo}/git/refs/heads/${branch}`);
      } catch {
        say(`note: delete the branch ${branch} by hand`);
      }
    }
  }
}

function stop(commit, why) {
  console.error(`not releasing ${commit}: ${why}`);
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`not releasing: the checks could not be read (${String(e.stderr || e.message).trim()})`);
      process.exit(1);
    },
  );
}
