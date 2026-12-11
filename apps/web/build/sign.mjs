// Release signing helpers (Node only). B2: the online key signs only under a root-signed delegation (see requireDelegation). The payload MUST equal src/update/manifest.ts signingPayload() byte-for-byte;
// release.test.ts cross-checks both implementations. The private key is held in memory only: never written, logged or put in argv.
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { PINNED_PQ_ROOT, PINNED_ROOTS, PINNED_ROOT_THRESHOLD, resolveReleaseKey, verifyDelegation } from "./verify-release.mjs";
import { checkDescription, ed25519PublicHex, readEd25519, sha256Hex } from "./secret-reader.mjs";

/** The first online key (2026-10-28). Releases pick their key from the delegation (`currentReleaseKeyId`); this id is the fallback. */
export const RELEASE_KEY_ID = "om-release-2026-10-28";
export const VAULT_NOTE = "OM release signing key (ed25519) - lonunjie"; // the vault ITEM name of RELEASE_KEY_ID (a secure note whose hidden field holds the key)

// Online-key rotation (deploy/KEY-CEREMONY.md step 9). A renewal keeps each key's own window, so the online key itself must be
// rotated before its `notAfter`. Ids are `om-release-YYYY-MM-DD`; each key lives in its own agents'-vault item, the key in the
// hidden field `ed25519-pkcs8-YYYY-MM-DD` of the same date. The first key keeps its original item name.
const ONLINE_ID = /^om-release-(\d{4}-\d{2}-\d{2})$/;
/** The agents'-vault item name that holds the online key `keyId`. */
export const onlineKeyItemName = (keyId) => {
  if (!ONLINE_ID.test(keyId ?? "")) throw new Error("online key ids look like om-release-YYYY-MM-DD");
  return keyId === RELEASE_KEY_ID ? VAULT_NOTE : `OM release signing key (ed25519) ${keyId} - lonunjie`;
};
/** The hidden field that holds the online key `keyId`: `ed25519-pkcs8-` and the date in the id. */
export const onlineKeyField = (keyId) => {
  const m = ONLINE_ID.exec(keyId ?? "");
  if (!m) throw new Error("online key ids look like om-release-YYYY-MM-DD");
  return `ed25519-pkcs8-${m[1]}`;
};
/**
 * The online key a release made now should use: among the delegation's Ed25519 keys that are not revoked and inside their
 * window at `now`, the one with the latest `notBefore` (a freshly rotated key wins over the key it replaces). null if none.
 * Only a choice of key id: requireDelegation still checks the root signatures before anything is signed.
 */
export const currentReleaseKeyId = (delegation, now = Date.now()) => {
  if (!isRecord(delegation) || !Array.isArray(delegation.keys)) return null;
  const revoked = Array.isArray(delegation.revoked) ? delegation.revoked : [];
  const live = delegation.keys.filter((k) => isRecord(k) && k.alg === "ed25519" && typeof k.keyId === "string" && !revoked.includes(k.keyId)
    && Date.parse(k.notBefore) <= now && now <= Date.parse(k.notAfter));
  live.sort((a, b) => Date.parse(b.notBefore) - Date.parse(a.notBefore) || (a.keyId < b.keyId ? -1 : 1));
  return live[0]?.keyId ?? null;
};

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** Mirror of canonicalJson in src/update/manifest.ts. */
export const canonicalJson = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};
export const signingPayload = (m) => Buffer.from(canonicalJson({ ...m, signature: null }), "utf8");

/** The documented hidden-field name of the online key in the agents' vault item; the legacy name `secret` is the fallback alias. */
export const ONLINE_KEY_FIELD = "ed25519-pkcs8-2026-10-28";
/**
 * The online key from vault-item JSON (`bw get item`: the hidden custom field `ed25519-pkcs8-*` (legacy name `secret`), else the legacy note body) or from raw
 * text/file contents (multi-line PEM, one-line PEM, or base64 PKCS8 DER). Returns canonical PKCS8 PEM. Content-free errors.
 */
export const pemFromSecretText = (text, fieldName = ONLINE_KEY_FIELD) => {
  const r = readEd25519(text, { fieldName });
  const pub = ed25519PublicHex(r.pem);
  checkDescription(r.notes, { publicKey: pub, fingerprint: sha256Hex(Buffer.from(pub, "hex")) });
  return r.pem;
};
/** Reads the online key `keyId` from the agents' vault (its own item and dated hidden field), in memory only. */
export const pemFromVault = (keyId = RELEASE_KEY_ID) => {
  const bw = join(homedir(), "dig/bin/bw-agent");
  const r = spawnSync(bw, ["--profile", "lonunjie-agents", "get", "item", onlineKeyItemName(keyId)], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`vault read failed (exit ${r.status})`); // never echo stdout/stderr: may carry secrets
  return pemFromSecretText(r.stdout, onlineKeyField(keyId));
};
const rawPublicHex = (key) => createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");

/**
 * Refuses (throws) unless the delegation is signed by the pinned root(s), unexpired, lists `keyId` as a valid,
 * unrevoked Ed25519 key inside its window, and that listed public key is the one `pem` belongs to.
 * Returns the delegation. Messages carry reason codes only, never key material.
 * ADR-0182: once a PQ root is pinned (`pq`), the signing tool is stricter than a client in transition: it also insists on the
 * ML-DSA-65 co-signature, whatever the delegation's own `pqRequired` says, so no release ships under an Ed25519-only chain. A caller-supplied `roots` (tests) never inherits the production PQ pin.
 */
export const requireDelegation = (delegation, pem, keyId, { roots = PINNED_ROOTS, threshold = PINNED_ROOT_THRESHOLD, now = Date.now(), pq = roots === PINNED_ROOTS ? PINNED_PQ_ROOT : null } = {}) => {
  if (delegation === undefined || delegation === null) throw new Error("delegation missing: run the key ceremony (deploy/KEY-CEREMONY.md) and pass --delegation <file>");
  const d = verifyDelegation(delegation, { keys: roots, threshold, pq, pqRequired: pq !== null }, { now });
  if (!d.ok) throw new Error(`delegation refused: ${d.reason}`);
  const k = resolveReleaseKey(d.delegation, keyId, "ed25519", now);
  if (!k.ok) throw new Error(`delegation does not authorise key ${keyId}: ${k.reason}`);
  if (rawPublicHex(createPrivateKey(pem)) !== k.pub) throw new Error(`the signing key does not match the public key the delegation lists for ${keyId}`);
  return d.delegation;
};

/** Returns {alg,keyId,sig} (sig base64) over the manifest's signing payload (which includes manifest.delegation). Refuses without a valid delegation (B2). */
export const signManifest = (manifest, pem, keyId = RELEASE_KEY_ID, trust = {}) => {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("signing key is not ed25519");
  requireDelegation(manifest.delegation, pem, keyId, trust);
  return { alg: "ed25519", keyId, sig: sign(null, signingPayload(manifest), key).toString("base64") };
};
