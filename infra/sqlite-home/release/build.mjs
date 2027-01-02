#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the signed OM Beacon release (ADR-0477): one self-contained archive per processor (the pinned Node.js and the bundled Beacon), a
// signed manifest and the installer. Signing is the web and relay releases' own. It publishes nothing.
// Usage: node build.mjs (--sign-from-vault | --sign-with-key-file <key>) [--out <dir>] [--delegation <file>] [--key-id <id>] [--node-dir <dir>]
//                       [--append-digest-log [file]] [--allow-dirty] [--test-roots-file <file>] [--released-at <time>] [--version x.y.z]
// --node-dir holds already downloaded node-v<version>-linux-<arch>.tar.gz files (checked against release/node.json either way).
// --test-roots-file, --released-at and --version are for tests and only work with --sign-with-key-file.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { cleanBuildEnv, pollutedKeys } from "../../../apps/web/build/clean-env.mjs";
import { appendEntry } from "../../../apps/web/build/digest-log.mjs";
import { RELEASE_KEY_ID, pemFromSecretText, pemFromVault, signManifest } from "../../../apps/web/build/sign.mjs";
import { PINNED_PQ_ROOT, PINNED_ROOTS, PINNED_ROOT_THRESHOLD, verifyManifestSignature } from "../../../apps/web/build/verify-release.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const beaconRoot = resolve(here, "..");
const repoRoot = resolve(beaconRoot, "../..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const fail = (m) => { console.error(`beacon release: ${m}`); process.exit(1); };
const sha = (b) => createHash("sha256").update(b).digest("hex");

const polluted = pollutedKeys(process.env);
if (polluted.length > 0) fail(`refusing to build: environment variable(s) set that could change what is built: ${polluted.join(", ")}. Unset them.`);
const fromVault = flag("--sign-from-vault");
const keyFile = opt("--sign-with-key-file");
if (fromVault === (keyFile !== undefined)) fail("pick exactly one of --sign-from-vault and --sign-with-key-file <key>");
const testRootsFile = opt("--test-roots-file");
for (const n of ["--test-roots-file", "--released-at", "--version"]) if (flag(n) && keyFile === undefined) fail(`${n} is only valid with --sign-with-key-file (tests)`);
const testTrust = testRootsFile === undefined ? undefined : { pq: null, ...JSON.parse(readFileSync(testRootsFile, "utf8")) };
const trust = testTrust ?? { roots: PINNED_ROOTS, threshold: PINNED_ROOT_THRESHOLD, pq: PINNED_PQ_ROOT };
const git = (...a) => spawnSync("git", a, { cwd: repoRoot, encoding: "utf8" }).stdout.trim();
const commit = git("rev-parse", "HEAD");
if (!flag("--allow-dirty")) {
  const dirty = git("status", "--porcelain", "--", "infra", "packages/om-home-wire", "apps/web/build", "pnpm-lock.yaml");
  if (dirty !== "") fail(`refusing to sign: uncommitted changes in what this release is built from:\n${dirty}`);
}
const version = opt("--version") ?? JSON.parse(readFileSync(join(beaconRoot, "package.json"), "utf8")).version;
const node = JSON.parse(readFileSync(join(here, "node.json"), "utf8"));
// Tests pin the checksums of their stand-in runtime in the folder they pass.
const pins = testTrust && opt("--node-dir") ? JSON.parse(readFileSync(join(resolve(opt("--node-dir")), "sha256.json"), "utf8")) : node.sha256;
const out = resolve(opt("--out") ?? join(beaconRoot, "dist/release"), version);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = { absWorkingDir: beaconRoot, bundle: true, format: "esm", platform: "node", target: "node24" };
const server = join(out, "beacon.mjs");
execFileSync(process.execPath, [join(beaconRoot, "build.mjs"), server], { env: cleanBuildEnv(process.env) });
const ctl = join(out, "ctl.mjs");
await build({
  ...common, entryPoints: ["src/ctl/main.ts"], outfile: ctl,
  define: testTrust ? { __OM_TEST_TRUST__: JSON.stringify(testTrust) } : {},
  // The verifier ships as its own file, a byte copy: it has a command-line entry of its own that must not run inside this bundle.
  plugins: [{ name: "verify-chain", setup: (b) => b.onResolve({ filter: /verify-release\.mjs$/ }, () => ({ path: "./verify-chain.mjs", external: true })) }],
});
const verifyChain = join(repoRoot, "apps/web/build/verify-release.mjs");

const files = [];
for (const arch of ["x64", "arm64"]) {
  const name = `node-v${node.version}-linux-${arch}`;
  const work = mkdtempSync(join(tmpdir(), "om-beacon-build-"));
  try {
    let archive;
    if (opt("--node-dir")) archive = readFileSync(join(resolve(opt("--node-dir")), `${name}.tar.gz`));
    else {
      const r = await fetch(`https://nodejs.org/dist/v${node.version}/${name}.tar.gz`);
      if (!r.ok) fail(`could not download ${name} (${r.status})`);
      archive = Buffer.from(await r.arrayBuffer());
    }
    if (sha(archive) !== pins[arch]) fail(`${name}.tar.gz does not match the pinned checksum (release/node.json)`);
    writeFileSync(join(work, "node.tar.gz"), archive);
    execFileSync("tar", ["-xzf", join(work, "node.tar.gz"), "-C", work]);
    const stage = join(work, "stage");
    mkdirSync(stage);
    copyFileSync(join(work, name, "bin/node"), join(stage, "node"));
    copyFileSync(join(work, name, "LICENSE"), join(stage, "LICENSE.node"));
    copyFileSync(server, join(stage, "beacon.mjs"));
    copyFileSync(ctl, join(stage, "ctl.mjs"));
    copyFileSync(verifyChain, join(stage, "verify-chain.mjs"));
    copyFileSync(join(repoRoot, "LICENSES/AGPL-3.0-or-later.txt"), join(stage, "LICENSE"));
    copyFileSync(join(beaconRoot, "node_modules/ws/LICENSE"), join(stage, "LICENSE.ws"));
    const file = `om-beacon-${version}-linux-${arch}.tar.gz`;
    execFileSync("tar", ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "--mtime=@0", "-czf", join(out, file), "-C", stage, "."], { env: { ...process.env, GZIP: "-n" } });
    const b = readFileSync(join(out, file));
    files.push({ arch, name: file, sha256: sha(b), bytes: b.byteLength });
  } finally { rmSync(work, { recursive: true, force: true }); }
}

writeFileSync(join(out, "install.sh"), readFileSync(join(here, "install.sh"), "utf8")
  .replaceAll("@NODE@", node.version).replace("@SHA_X64@", pins.x64).replace("@SHA_ARM64@", pins.arm64)
  .replace("@VERIFY@\n", () => readFileSync(verifyChain, "utf8")).replace("@CTL@\n", () => readFileSync(ctl, "utf8")));
rmSync(server);
rmSync(ctl);

let pem;
try { pem = fromVault ? pemFromVault() : pemFromSecretText(readFileSync(keyFile, "utf8")); } catch (e) { fail(`reading the signing key failed: ${e.message}`); }
const delegation = JSON.parse(readFileSync(resolve(opt("--delegation") ?? join(repoRoot, "apps/web/release-delegation.json")), "utf8"));
const unsigned = { format: "om.beacon-release/1", version, releasedAt: opt("--released-at") ?? new Date().toISOString(), node: node.version, files, createdFrom: { gitCommit: commit }, delegation, signature: null };
const signature = signManifest(unsigned, pem, opt("--key-id") ?? RELEASE_KEY_ID, trust);
const manifest = { ...unsigned, signature: { alg: signature.alg, keyId: signature.keyId, sig: signature.sig } };
const text = JSON.stringify(manifest, null, 2) + "\n";
writeFileSync(join(out, "beacon-manifest.json"), text);
const sums = [...files.map((f) => `${f.sha256}  ${f.name}`), ...["beacon-manifest.json", "install.sh"].map((n) => `${sha(readFileSync(join(out, n)))}  ${n}`)].join("\n") + "\n";
writeFileSync(join(out, "SHA256SUMS"), sums);
const verdict = verifyManifestSignature(manifest, { keys: trust.roots, threshold: trust.threshold, pq: trust.pq, pqRequired: trust.pq !== null });
if (!verdict.ok) fail(`the release does not verify: ${verdict.reason}`);
if (flag("--append-digest-log")) {
  const next = opt("--append-digest-log");
  const log = resolve(next && !next.startsWith("--") ? next : join(repoRoot, "deploy/release-log/beacon-digests.jsonl"));
  appendEntry(log, { version, commit, manifestSha256: sha(Buffer.from(text)), sha256sumsSha256: sha(Buffer.from(sums)) }, pem, manifest.signature.keyId, delegation, trust);
  console.log(`beacon release: digests appended to ${log}`);
}
console.log(`beacon release: signed om-beacon ${version} (commit ${commit.slice(0, 12)})\n  folder ${out}`);
