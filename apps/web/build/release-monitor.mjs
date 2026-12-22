// An outside monitor for OM's releases (SOFTWARE_SUPPLY_CHAIN_AND_UPDATES section 6, ADR-0133): someone who is not OM runs this on their
// own machine or CI, from a commit of OM they chose. It only reads. It checks that
//   - the release logs OM publishes chain to OM's pinned release roots and that no line it has seen was changed or dropped;
//   - Sigstore's public log (Rekor) only ever grew since the last run, and holds each release;
//   - the public log holds nothing else signed by an OM release key.
// With a key of its own it then signs one observation per release: "I saw this release digest in the public log". It never approves,
// blocks or signs a release. Node built-ins only, so there is nothing to install. See deploy/monitor/README.md.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { entryPayload, lineTexts, verifyLog } from "./digest-log.mjs";
import { checkReceipt, readCheckpoint, REKOR_KEY, signedLines } from "./public-log.mjs";
import { canonicalJson } from "./sign.mjs";

/** The observation is signed with every algorithm named here: hybrid, so neither one alone has to hold. */
export const SIGNING = ["ed25519", "ml-dsa-65"];
export const OBSERVATION_DOMAIN = "om.release-observation/0\n";
const LOGS = { "digests.jsonl": "om-web", "relay-digests.jsonl": "om-relay" };
export const SOURCE = "https://raw.githubusercontent.com/lonunjie/om/main/deploy/release-log/";
const REKOR = "https://rekor.sigstore.dev";
/** A release is logged and published minutes apart, so a fresh entry or line is looked at again next run before it is called wrong. */
const UNKNOWN_GRACE_MS = 2 * 60 * 60 * 1000;
const UNPUBLISHED_GRACE_MS = 24 * 60 * 60 * 1000;
const sha = (...b) => createHash("sha256").update(Buffer.concat(b.map((x) => Buffer.from(x)))).digest();

/** RFC 9162 section 2.1.4.2: true only if the tree of `second` leaves starts with exactly the tree of `first` leaves. */
export const consistent = (first, firstRoot, second, secondRoot, path) => {
  if (first > second || first < 1) return false;
  if (first === second) return path.length === 0 && firstRoot.equals(secondRoot);
  const proof = [...path];
  if ((BigInt(first) & (BigInt(first) - 1n)) === 0n) proof.unshift(firstRoot);
  if (proof.length === 0) return false;
  let fn = BigInt(first) - 1n;
  let sn = BigInt(second) - 1n;
  while ((fn & 1n) === 1n) { fn >>= 1n; sn >>= 1n; }
  let fr = proof[0];
  let sr = proof[0];
  for (const c of proof.slice(1)) {
    if (sn === 0n) return false;
    if ((fn & 1n) === 1n || fn === sn) {
      fr = sha([1], c, fr);
      sr = sha([1], c, sr);
      while ((fn & 1n) === 0n && fn !== 0n) { fn >>= 1n; sn >>= 1n; }
    } else sr = sha([1], sr, c);
    fn >>= 1n; sn >>= 1n;
  }
  return sn === 0n && fr.equals(firstRoot) && sr.equals(secondRoot);
};

const keyIdOf = (publicKey) => sha(publicKey.export({ type: "spki", format: "der" })).toString("hex").slice(0, 16);

/** Two new private keys as one PEM text, and the matching public keys as another. */
export const keygen = () => {
  const pairs = SIGNING.map((alg) => generateKeyPairSync(alg));
  return {
    privatePem: pairs.map((p) => p.privateKey.export({ type: "pkcs8", format: "pem" })).join(""),
    publicPem: pairs.map((p) => p.publicKey.export({ type: "spki", format: "pem" })).join(""),
  };
};
const pems = (text) => text.match(/-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----\n?/g) ?? [];
const payload = (o) => Buffer.from(OBSERVATION_DOMAIN + canonicalJson({ ...o, signatures: undefined }), "utf8");

export const signObservation = (observation, privatePem) => {
  const keys = pems(privatePem).map((p) => createPrivateKey(p));
  if (keys.map((k) => k.asymmetricKeyType).join() !== SIGNING.join()) throw new Error(`the monitor key must hold ${SIGNING.join(" then ")}`);
  return { ...observation, signatures: keys.map((k) => ({ alg: k.asymmetricKeyType, keyId: keyIdOf(createPublicKey(k)), sig: sign(null, payload(observation), k).toString("base64") })) };
};

/** True only if every algorithm in SIGNING has a good signature from the monitor's published keys. */
export const verifyObservation = (observation, publicPem) => {
  const keys = pems(publicPem).map((p) => createPublicKey(p));
  return SIGNING.every((alg) => {
    const k = keys.find((x) => x.asymmetricKeyType === alg);
    const s = observation.signatures?.find((x) => x.alg === alg);
    return k !== undefined && s !== undefined && verify(null, payload(observation), k, Buffer.from(s.sig, "base64"));
  });
};

/** `name` under an https address or a local folder; `undefined` when it is not there. */
export const reader = (from, send = fetch) => async (name) => {
  if (!from.startsWith("https://")) return existsSync(join(from, name)) ? readFileSync(join(from, name), "utf8") : undefined;
  const r = await send(from + name, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`could not read ${name}: ${r.status}`);
  return r.text();
};

/**
 * One run. `state` is what the last run returned (`{}` at first). Returns the new state, the observations made now, `alarms` (something
 * is wrong: tell people) and `notes` (nothing to do yet). Throws when it could not look at all, which proves nothing either way.
 */
export const run = async ({ read, state = {}, privatePem, send = fetch, now = Date.now(), rekorKey = REKOR_KEY, trust }) => {
  const alarms = [];
  const notes = [];
  const observations = [];
  const next = { version: 1, rekor: state.rekor, logs: { ...state.logs }, seen: { ...state.seen } };
  const ask = async (path, body) => {
    const r = await send(REKOR + path, { ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }), headers: { accept: "application/json", "content-type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`the public log answered ${r.status} to ${path}`);
    return r.json();
  };

  // 1. The public log only grew.
  const info = await ask("/api/v1/log");
  try {
    const tree = readCheckpoint(info.signedTreeHead, rekorKey);
    if (tree.size !== info.treeSize || tree.root.toString("hex") !== info.rootHash || !tree.origin.endsWith(` - ${info.treeID}`)) throw new Error("it says one thing and signs another");
    const old = state.rekor;
    if (old !== undefined) {
      // Rekor starts a new tree now and then; the one seen last must then be among the frozen ones, and have only grown.
      const later = old.treeID === info.treeID ? info : info.inactiveShards?.find((s) => s.treeID === old.treeID);
      if (later === undefined) throw new Error("the tree seen last time is gone");
      const laterRoot = readCheckpoint(later.signedTreeHead, rekorKey);
      const proof = later.treeSize === old.size ? { hashes: [] } : await ask(`/api/v1/log/proof?firstSize=${old.size}&lastSize=${later.treeSize}&treeID=${old.treeID}`);
      if (!consistent(old.size, Buffer.from(old.root, "hex"), later.treeSize, laterRoot.root, proof.hashes.map((h) => Buffer.from(h, "hex")))) throw new Error("it is not the old tree with more added");
    }
    next.rekor = { treeID: info.treeID, size: info.treeSize, root: info.rootHash, checkpoint: info.signedTreeHead };
  } catch (e) {
    if (/answered \d/.test(e.message)) throw e;
    alarms.push(`The public log was rewritten or signs wrongly: ${e.message}`);
  }

  // 2. What OM publishes is signed by its release roots, and nothing seen before changed.
  const dir = mkdtempSync(join(tmpdir(), "om-monitor-"));
  const lines = [];
  const releaseKeys = new Map();
  try {
    for (const name of Object.keys(LOGS)) {
      const text = await read(name);
      if (text === undefined) { alarms.push(`OM no longer publishes ${name}`); continue; }
      writeFileSync(join(dir, name), text);
      const texts = lineTexts(join(dir, name));
      const hashes = texts.map((l) => sha(l).toString("hex"));
      const before = state.logs?.[name] ?? [];
      if (before.some((h, i) => hashes[i] !== h)) { alarms.push(`OM changed or removed a line of ${name} that was already published`); continue; }
      mkdirSync(join(dir, "delegations"), { recursive: true });
      for (const l of texts) {
        const d = JSON.parse(l).signature?.delegation?.sha256;
        if (!/^[0-9a-f]{64}$/.test(d ?? "") || existsSync(join(dir, "delegations", `${d}.json`))) continue;
        const body = await read(`delegations/${d}.json`);
        if (body !== undefined) writeFileSync(join(dir, "delegations", `${d}.json`), body);
      }
      const v = verifyLog(join(dir, name), trust);
      if (!v.ok) { alarms.push(`${name} does not verify against OM's release roots: ${v.errors.join("; ")}`); continue; }
      lines.push(...signedLines(join(dir, name), trust));
      next.logs[name] = hashes;
    }

    // 3. Each release is in the public log.
    for (const { log, entry, pub } of lines) {
      const id = `${log} ${entry.version}`;
      releaseKeys.set(pub, true);
      if (next.seen[id] !== undefined) continue;
      const data = sha(entryPayload(entry)).toString("hex");
      const found = await ask("/api/v1/index/retrieve", { hash: `sha256:${data}` });
      let why = "it is not there";
      for (const uuid of found) {
        const [[, e]] = Object.entries(await ask(`/api/v1/log/entries/${uuid}`));
        const receipt = { body: e.body, logID: e.logID, logIndex: e.logIndex, integratedTime: e.integratedTime, signedEntryTimestamp: e.verification.signedEntryTimestamp, inclusionProof: e.verification.inclusionProof };
        try { checkReceipt(receipt, entry, pub, rekorKey); } catch (err) { why = err.message; continue; }
        next.seen[id] = uuid;
        const observation = {
          type: "om.release-observation/0", distribution: LOGS[log], version: entry.version, commit: entry.commit,
          releaseDigest: entry.manifestSha256, sha256sumsDigest: entry.sha256sumsSha256,
          logId: e.logID, logIndex: e.logIndex, checkpoint: e.verification.inclusionProof.checkpoint, observedAt: new Date(now).toISOString(),
        };
        if (privatePem !== undefined) observations.push(signObservation(observation, privatePem));
        break;
      }
      if (next.seen[id] === undefined) (now - Date.parse(entry.time) > UNPUBLISHED_GRACE_MS ? alarms : notes).push(`${id} is not proven to be on the public log: ${why}`);
    }

    // 4. A release key signed nothing public that OM does not list.
    const known = new Set(Object.values(next.seen).map((u) => u.slice(-64)));
    for (const pub of releaseKeys.keys()) {
      const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from("302a300506032b6570032100" + pub, "hex").toString("base64")}\n-----END PUBLIC KEY-----\n`;
      for (const uuid of await ask("/api/v1/index/retrieve", { publicKey: { format: "x509", content: Buffer.from(pem).toString("base64") } })) {
        if (known.has(uuid.slice(-64))) continue;
        const [[, e]] = Object.entries(await ask(`/api/v1/log/entries/${uuid}`));
        (now - e.integratedTime * 1000 > UNKNOWN_GRACE_MS ? alarms : notes).push(`An OM release key signed something that is not in OM's release logs: https://search.sigstore.dev/?logIndex=${e.logIndex}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { state: next, observations, alarms, notes };
};

/** Makes a new monitor's folder: the scheduled job pinned to this checkout's commit, and its keys beside it (never inside). */
export const init = (target, { commit, template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../deploy/monitor/workflow.yml"), "utf8") }) => {
  const dir = resolve(target);
  const keyFile = `${dir}.key`;
  if (existsSync(dir) || existsSync(keyFile)) throw new Error(`${dir} or ${keyFile} already exists`);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("run this inside a git checkout of OM");
  const keys = keygen();
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(keyFile, keys.privatePem, { mode: 0o600 });
  writeFileSync(join(dir, "monitor.pub"), keys.publicPem);
  writeFileSync(join(dir, ".github/workflows/monitor.yml"), template.replaceAll("OM_COMMIT", commit));
  writeFileSync(join(dir, "README.md"), `# An outside monitor for OM releases\n\nWhat this does and does not prove: https://github.com/lonunjie/om/blob/${commit}/deploy/monitor/README.md\n\nThe monitor's public keys are in [monitor.pub](monitor.pub). Signed observations are in state/observations.jsonl.\n`);
  return { dir, keyFile };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  try {
    if (cmd === "init" && args[0] !== undefined) {
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8" }).trim();
      const { dir, keyFile } = init(args[0], { commit });
      console.log(`Made ${dir} (public) and ${keyFile} (secret: never commit or send it).\n\nNext, with the GitHub CLI:\n  cd ${dir} && git init -b main && git add . && git commit -m "OM release monitor" && gh repo create om-monitor --public --source . --push\n  gh secret set OM_MONITOR_KEY < ${keyFile}\n  gh workflow run monitor.yml\n\nThen keep ${keyFile} somewhere safe or delete it, and send OM the address of your repository.`);
    } else if (cmd === "check") {
      const stateDir = flag("--state") ?? "state";
      const privatePem = process.env["OM_MONITOR_KEY"] || undefined;
      if (args.includes("--sign") && privatePem === undefined) throw new Error("OM_MONITOR_KEY is not set, so nothing can be signed");
      const file = join(stateDir, "state.json");
      const r = await run({ read: reader(flag("--from") ?? SOURCE), state: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}, privatePem });
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(file, JSON.stringify(r.state, null, 2) + "\n");
      if (r.observations.length > 0) appendFileSync(join(stateDir, "observations.jsonl"), r.observations.map((o) => JSON.stringify(o) + "\n").join(""));
      for (const n of r.notes) console.log("note:", n);
      for (const a of r.alarms) console.error("ALARM:", a);
      console.log(`${r.alarms.length === 0 ? "OK" : "ALARM"}: ${Object.keys(r.state.seen).length} releases seen on the public log, ${r.observations.length} new observations`);
      process.exit(r.alarms.length === 0 ? 0 : 1);
    } else {
      console.error("usage: node release-monitor.mjs init <new-folder> | check [--state <dir>] [--from <dir|url>] [--sign]");
      process.exit(2);
    }
  } catch (e) { console.error("COULD NOT CHECK:", e.message); process.exit(2); }
}
