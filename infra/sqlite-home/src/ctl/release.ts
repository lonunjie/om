// SPDX-License-Identifier: AGPL-3.0-or-later
// The signed Beacon release (ADR-0477): what the manifest holds and when it may be believed. The signature chain is the web and relay
// releases' own (pinned offline root, root-signed delegation, Ed25519 manifest signature, ML-DSA-65 co-signature on the delegation).
import { createHash } from "node:crypto";
import { PINNED_PQ_ROOT, PINNED_ROOTS, PINNED_ROOT_THRESHOLD, verifyManifestSignature, type PqRootPin, type RootKeyDescriptor } from "../../../../apps/web/build/verify-release.mjs";

export const MANIFEST_FORMAT = "om.beacon-release/1";
export const MANIFEST_FILE = "beacon-manifest.json";
export const ARCHES = ["x64", "arm64"] as const;
export type Arch = (typeof ARCHES)[number];

export interface Artifact { arch: Arch; name: string; sha256: string; bytes: number }
export interface Manifest { version: string; releasedAt: string; node: string; files: Artifact[]; delegationVersion: number }
export interface Trust { roots: Record<string, RootKeyDescriptor>; threshold: number; pq: PqRootPin | null }

/** Replaced at build time only for test releases (release/build.mjs --test-roots-file). A published build pins the real roots. */
declare const __OM_TEST_TRUST__: Trust | undefined;
export const trust = (): Trust => (typeof __OM_TEST_TRUST__ === "undefined"
  ? { roots: PINNED_ROOTS, threshold: PINNED_ROOT_THRESHOLD, pq: PINNED_PQ_ROOT }
  : __OM_TEST_TRUST__);

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** -1, 0 or 1 for two strict x.y.z versions; throws on anything else. */
export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a), y = SEMVER.exec(b);
  if (!x || !y) throw new Error("not a strict x.y.z version");
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** Parses and verifies a manifest. Nothing in it is used unless the signature holds. */
export function verifyBeaconManifest(text: string, opts: { trust?: Trust; now?: number; delegationFloor?: number | null } = {}): Manifest {
  const pin = opts.trust ?? trust();
  const m: unknown = JSON.parse(text);
  if (!record(m) || m["format"] !== MANIFEST_FORMAT) throw new Error("not a Beacon release manifest");
  const sig = verifyManifestSignature(m, { keys: pin.roots, threshold: pin.threshold, pq: pin.pq, pqRequired: pin.pq !== null },
    { ...(opts.now === undefined ? {} : { now: opts.now }), floor: opts.delegationFloor ?? null });
  if (!sig.ok) throw new Error(`the release signature does not verify (${sig.reason})`);
  const { version, releasedAt, node, files } = m;
  if (typeof version !== "string" || !SEMVER.test(version) || typeof releasedAt !== "string" || Number.isNaN(Date.parse(releasedAt))
    || typeof node !== "string" || !Array.isArray(files)) throw new Error("malformed release manifest");
  const list = files.map((f: unknown): Artifact => {
    if (!record(f) || !(ARCHES as readonly unknown[]).includes(f["arch"]) || typeof f["name"] !== "string" || !/^om-beacon-[0-9.]+-linux-(x64|arm64)\.tar\.gz$/.test(f["name"])
      || typeof f["sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(f["sha256"]) || !Number.isSafeInteger(f["bytes"]) || (f["bytes"] as number) <= 0) throw new Error("malformed release file entry");
    return { arch: f["arch"] as Arch, name: f["name"], sha256: f["sha256"], bytes: f["bytes"] as number };
  });
  return { version, releasedAt, node, files: list, delegationVersion: sig.delegationVersion };
}

export function checkArtifact(bytes: Uint8Array, entry: Artifact): void {
  if (bytes.byteLength !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw new Error(`${entry.name} does not match the signed release`);
}
