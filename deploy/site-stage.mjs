#!/usr/bin/env node
// Stages a VERIFIED, signed OM release folder into a checkout of the public website repo (lonunjie/om.lonunjie.org)
// on a non-main branch, for a Cloudflare Pages preview. Only public/ and functions/ (the setup pass-through, ADR-0353) are written; the site repo has no release/ (ADR-0186). Never commits, pushes or touches main. See CUTOVER.md.
//   node deploy/site-stage.mjs <release-folder> <website-repo> [--relay <relay-release-folder>] [--allow-unsigned]   (--allow-unsigned: DEV bundles only, never main)
// --relay also stages a signed relay release under public/relay-release/, where the "Sign in to Cloudflare" setup fetches it (ADR-0349);
// it is verified first (signature chain, digests) and copied as is.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const relayAt = argv.indexOf("--relay");
const relayDir = relayAt < 0 ? undefined : argv[relayAt + 1];
const args = argv.filter((a, i) => !a.startsWith("--") && !(relayAt >= 0 && i === relayAt + 1));
const allowUnsigned = process.argv.includes("--allow-unsigned");
const fail = (m) => { console.error(`site-stage: ${m}`); process.exit(1); };
if (args.length !== 2 || (relayAt >= 0 && (relayDir === undefined || relayDir.startsWith("--")))) fail("usage: site-stage.mjs <release-folder> <website-repo> [--relay <relay-release-folder>] [--allow-unsigned]");
const [rel, repo] = args.map((p) => resolve(p));
for (const p of [join(rel, "site"), join(rel, "verify.mjs")]) if (!existsSync(p)) fail(`not a release folder (missing ${p})`);
const git = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
if (branch.status !== 0) fail("the website path is not a git checkout");
const b = branch.stdout.trim();
if (b === "main" || b === "master" || b === "HEAD") fail(`refusing to stage on '${b}': switch to a preview branch (production deploys are the operator's)`);
if (git("status", "--porcelain").stdout.trim() !== "") fail("the website checkout has uncommitted changes; commit or stash them first");
const v = spawnSync("node", [join(rel, "verify.mjs"), rel, ...(allowUnsigned ? [] : ["--require-signed"])], { encoding: "utf8" });
if (v.status !== 0) fail(`release verification failed:\n${v.stdout}${v.stderr}`);

let relay;
if (relayDir !== undefined) {
  relay = resolve(relayDir);
  for (const p of [join(relay, "relay-manifest.json"), join(relay, "relay", "worker.js"), join(relay, "verify.mjs")]) if (!existsSync(p)) fail(`not a relay release folder (missing ${p})`);
  // The relay release's own verifier: the same pinned root, delegation and release key as the web release, and every file's digest.
  const rv = spawnSync("node", [join(relay, "verify.mjs"), relay], { encoding: "utf8" });
  if (rv.status !== 0) fail(`relay release verification failed:\n${rv.stdout}${rv.stderr}`);
}

const clear = (d) => { if (existsSync(d)) for (const e of readdirSync(d)) rmSync(join(d, e), { recursive: true, force: true }); else mkdirSync(d, { recursive: true }); };
clear(join(repo, "public"));
cpSync(join(rel, "site"), join(repo, "public"), { recursive: true });
if (relay !== undefined) cpSync(relay, join(repo, "public", "relay-release"), { recursive: true });
// The setup pass-through (ADR-0353): Pages runs functions/ at the repository root, outside public/. It comes from the verified
// release folder and replaces whatever was there, so the site never runs a function that is not part of this release.
rmSync(join(repo, "functions"), { recursive: true, force: true });
if (existsSync(join(rel, "functions"))) cpSync(join(rel, "functions"), join(repo, "functions"), { recursive: true });
console.log(`staged ${rel} into ${repo} on branch ${b}: public/ and functions/ (Pages). There is no release/ folder (ADR-0186). Review, commit and push this branch for a preview; do not merge to main without the operator.`);
