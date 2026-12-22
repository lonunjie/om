// Puts every signed line of OM's release digest logs on Sigstore's public append-only log (Rekor, rekor.sigstore.dev), and keeps the
// log's receipt in deploy/release-log/public-log.jsonl. The line's existing Ed25519 signature is what is published, so no key is read
// and nothing is signed here. Rekor stores the sha256 of the signed line, the signature and the release public key: nothing else.
// An entry there can never be changed or removed. A receipt proves that the release was made public, not that anybody looked at it.
import { createHash, createPublicKey, verify } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LOG, delegationsDir, entryPayload, lineTexts, verifyLog } from "./digest-log.mjs";
import { canonicalJson } from "./sign.mjs";
import { resolveReleaseKey } from "./verify-release.mjs";

export const LOGS = [DEFAULT_LOG, join(dirname(DEFAULT_LOG), "relay-digests.jsonl")];
export const RECEIPTS = join(dirname(DEFAULT_LOG), "public-log.jsonl");
const REKOR = "https://rekor.sigstore.dev";
/** The public log's own key (https://rekor.sigstore.dev/api/v1/log/publicKey), pinned: a receipt signed by anything else is refused. */
export const REKOR_KEY = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwr
kBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==
-----END PUBLIC KEY-----
`;
const sha = (...b) => createHash("sha256").update(Buffer.concat(b)).digest();
const b64 = (v) => Buffer.from(v).toString("base64");
const keyId = (pem) => sha(createPublicKey(pem).export({ type: "spki", format: "der" }));

/** What is sent for one line: its signed bytes (Rekor keeps only their sha256), its signature and the release public key. */
export const proposal = (entry, pub) => {
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "hex")]);
  const pem = `-----BEGIN PUBLIC KEY-----\n${der.toString("base64")}\n-----END PUBLIC KEY-----\n`;
  return { apiVersion: "0.0.1", kind: "rekord", spec: { data: { content: b64(entryPayload(entry)) }, signature: { format: "x509", content: entry.signature.sig, publicKey: { content: b64(pem) } } } };
};

/** RFC 6962/9162 inclusion: the root that `leaf` at `index` and the audit path give for a tree of `size`. */
const rootFrom = (leaf, index, size, path) => {
  let [fn, sn, r] = [BigInt(index), BigInt(size) - 1n, leaf];
  if (fn < 0n || fn > sn) throw new Error("index outside the tree");
  for (const p of path) {
    if (sn === 0n) throw new Error("audit path too long");
    if ((fn & 1n) === 1n || fn === sn) {
      r = sha(Buffer.of(1), p, r);
      while ((fn & 1n) === 0n && fn !== 0n) { fn >>= 1n; sn >>= 1n; }
    } else r = sha(Buffer.of(1), r, p);
    fn >>= 1n; sn >>= 1n;
  }
  if (sn !== 0n) throw new Error("audit path too short");
  return r;
};

/** Throws unless `receipt` is the public log's signed statement that exactly this line, signed by this key, is in the log. */
export const checkReceipt = (receipt, entry, pub, rekorKey = REKOR_KEY) => {
  const want = proposal(entry, pub).spec;
  const body = JSON.parse(Buffer.from(receipt.body, "base64").toString("utf8"));
  const s = body.spec;
  if (body.kind !== "rekord" || s.data.hash.algorithm !== "sha256" || s.data.hash.value !== sha(entryPayload(entry)).toString("hex")) throw new Error("the receipt is for something else");
  if (s.signature.content !== want.signature.content || s.signature.publicKey.content !== want.signature.publicKey.content) throw new Error("the receipt carries another signature or key");
  const key = createPublicKey(rekorKey);
  const logID = keyId(rekorKey);
  if (receipt.logID !== logID.toString("hex")) throw new Error("the receipt is from another log");
  const { integratedTime, logIndex } = receipt;
  if (!verify("sha256", Buffer.from(canonicalJson({ body: receipt.body, integratedTime, logID: receipt.logID, logIndex })), key, Buffer.from(receipt.signedEntryTimestamp, "base64"))) throw new Error("the log's signature on the entry is wrong");
  const p = receipt.inclusionProof;
  const root = rootFrom(sha(Buffer.of(0), Buffer.from(receipt.body, "base64")), p.logIndex, p.treeSize, p.hashes.map((h) => Buffer.from(h, "hex")));
  const tree = readCheckpoint(p.checkpoint, rekorKey);
  if (tree.size !== p.treeSize || !tree.root.equals(root)) throw new Error("the entry is not in the tree the log signed");
};

/** The tree a checkpoint states, only if the log signed it: `origin` is the log's name line, `root` the tree's hash. */
export const readCheckpoint = (checkpoint, rekorKey = REKOR_KEY) => {
  const cut = checkpoint.indexOf("\n\n");
  const text = checkpoint.slice(0, cut + 1);
  const [origin, size, rootB64] = text.split("\n");
  const logID = keyId(rekorKey);
  const signed = cut > 0 && checkpoint.slice(cut + 2).split("\n").some((l) => {
    const raw = Buffer.from(l.split(" ")[2] ?? "", "base64");
    return raw.subarray(0, 4).equals(logID.subarray(0, 4)) && verify("sha256", Buffer.from(text), createPublicKey(rekorKey), raw.subarray(4));
  });
  if (!signed) throw new Error("the log's signature on its tree is wrong");
  return { origin, size: Number(size), root: Buffer.from(rootB64, "base64") };
};

/** Every line of a digest log whose own chain and signatures hold, with the release key that signed it. */
export const signedLines = (logFile, trust) => {
  const v = verifyLog(logFile, trust);
  if (!v.ok) throw new Error(`${basename(logFile)}: ${v.errors.join("; ")}`);
  return v.entries.map((entry) => {
    const s = entry.signature;
    const d = JSON.parse(readFileSync(join(delegationsDir(logFile), `${s.delegation.sha256}.json`), "utf8"));
    const k = resolveReleaseKey(d, s.keyId, "ed25519", Date.parse(entry.time));
    if (!k.ok) throw new Error(`${basename(logFile)} ${entry.version}: ${k.reason}`);
    return { log: basename(logFile), entry, pub: k.pub };
  });
};

const receiptsOf = (file) => new Map(lineTexts(file).map((l) => { const r = JSON.parse(l); return [`${r.log} ${r.version}`, r]; }));

/** Checks the receipts offline. `missing` lists signed lines that are not public yet. */
export const verifyReceipts = (logs = LOGS, file = RECEIPTS) => {
  const kept = receiptsOf(file);
  const [errors, missing] = [[], []];
  const lines = logs.filter((f) => existsSync(f)).flatMap(signedLines);
  for (const { log, entry, pub } of lines) {
    const name = `${log} ${entry.version}`;
    const r = kept.get(name);
    if (r === undefined) { missing.push(name); continue; }
    try { checkReceipt(r, entry, pub); } catch (e) { errors.push(`${name}: ${e.message}`); }
    kept.delete(name);
  }
  for (const name of kept.keys()) errors.push(`${name}: a receipt for a line that is not in the log`);
  return { ok: errors.length === 0, errors, missing, total: lines.length };
};

const read = async (url, init) => fetch(url, { ...init, headers: { accept: "application/json", "content-type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(30_000) });

/** Publishes the lines that have no receipt yet. Each receipt is checked before it is kept. A line that is already there is only fetched. */
export const publish = async (logs = LOGS, file = RECEIPTS, send = read) => {
  const v = verifyReceipts(logs, file);
  if (!v.ok) throw new Error(v.errors.join("; "));
  for (const { log, entry, pub } of logs.filter((f) => existsSync(f)).flatMap(signedLines)) {
    if (!v.missing.includes(`${log} ${entry.version}`)) continue;
    let res = await send(`${REKOR}/api/v1/log/entries`, { method: "POST", body: JSON.stringify(proposal(entry, pub)) });
    if (res.status === 409) {
      const uuid = /\/([0-9a-f]{64,80})$/.exec(res.headers.get("location") ?? "")?.[1];
      if (uuid === undefined) throw new Error(`${log} ${entry.version}: already public, but the log did not say where`);
      res = await send(`${REKOR}/api/v1/log/entries/${uuid}`);
    }
    if (!res.ok) throw new Error(`${log} ${entry.version}: the public log answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const [[uuid, e]] = Object.entries(await res.json());
    const receipt = { log, version: entry.version, uuid, logIndex: e.logIndex, integratedTime: e.integratedTime, logID: e.logID, body: e.body, signedEntryTimestamp: e.verification.signedEntryTimestamp, inclusionProof: e.verification.inclusionProof };
    checkReceipt(receipt, entry, pub);
    appendFileSync(file, JSON.stringify(receipt) + "\n");
    console.log(`public: ${log} ${entry.version} -> https://search.sigstore.dev/?logIndex=${e.logIndex}`);
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd !== "verify" && cmd !== "publish") { console.error("usage: node build/public-log.mjs verify | publish"); process.exit(2); }
  try {
    if (cmd === "publish") await publish();
    const r = verifyReceipts();
    for (const e of r.errors) console.error("FAIL:", e);
    for (const m of r.missing) console.error("not public yet:", m);
    console.log(`${r.ok ? "OK" : "FAILED"}: ${r.total - r.missing.length} of ${r.total} signed releases are on the public log`);
    process.exit(r.ok && r.missing.length === 0 ? 0 : 1);
  } catch (e) { console.error("FAIL:", e.message); process.exit(1); }
}
