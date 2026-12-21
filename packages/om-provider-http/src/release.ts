// SPDX-License-Identifier: MPL-2.0
// Asks the owner's own Beacon which signed relay release it runs (home-api.md 3.6, ADR-0358), with the setup secret this device holds.
import { RELEASE_PATH, parseRelease } from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";

/** `silent`: a Beacon from before this read existed. `unreachable`: no answer, or only a gateway's error page. `failed`: no secret here, refused or unreadable. */
export type RunningRelease = { readonly kind: "ok"; readonly version: string } | { readonly kind: "silent" } | { readonly kind: "unreachable" } | { readonly kind: "failed" };

export async function readRelease(base: string, http: HttpOptions): Promise<RunningRelease> {
  if (http.admission === undefined) return { kind: "failed" };
  const r = await exchange(http, `${base}${RELEASE_PATH}`, { method: "GET", maxReplyBytes: 256 });
  if (r.kind === "home") return r.error.name === "not_found" ? { kind: "silent" } : { kind: "failed" };
  if (r.kind !== "ok") return { kind: "unreachable" };
  try {
    const version = parseRelease(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)));
    return version === undefined ? { kind: "failed" } : { kind: "ok", version };
  } catch { return { kind: "failed" }; }
}
