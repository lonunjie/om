// SPDX-License-Identifier: MPL-2.0
// Which signed relay release a personal Home runs (home-api.md 3.6, ADR-0358). Asked by the owner only, so that a stranger cannot
// look up which Homes are behind on updates. A Home from before this read answers `not_found`.

export const RELEASE_FEATURE = "om.relay.release.v1";
export const RELEASE_PATH = "/v1/relay/release";

/** `major.minor.patch`, as in the signed relay manifest: no leading zeros, no suffix. */
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const isReleaseVersion = (v: unknown): v is string => typeof v === "string" && VERSION.test(v);

export const releaseBody = (version: string): { readonly version: string } => ({ version });

/** The version in the answer, or `undefined` for anything else. */
export function parseRelease(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const version = (v as Record<string, unknown>)["version"];
  return isReleaseVersion(version) ? version : undefined;
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. Both must be release versions. */
export function compareReleases(a: string, b: string): number {
  const x = VERSION.exec(a);
  const y = VERSION.exec(b);
  if (x === null || y === null) throw new Error("not a release version");
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  return 0;
}
