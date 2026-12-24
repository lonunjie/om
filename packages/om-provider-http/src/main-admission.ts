// SPDX-License-Identifier: MPL-2.0
// Whether the admission secret this device holds for a Beacon is the one the Beacon was set up with, or a linked device's own (ADR-0377).
import { DEVICES_PATH } from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";
import { readRelease } from "./release";

/** `unknown`: no usable answer, so the caller must not replace the secret. */
export async function holdsMainAdmission(base: string, http: HttpOptions): Promise<"yes" | "no" | "unknown"> {
  if (http.admission === undefined) return "no";
  const r = await exchange(http, `${base}${DEVICES_PATH}`, { method: "GET", maxReplyBytes: 16 * 1024 });
  if (r.kind === "ok") return "yes";
  if (r.kind !== "home") return "unknown";
  if (r.error.name === "unauthorized") return "no";
  if (r.error.name !== "not_found") return "unknown";
  // A Beacon from before linked devices had secrets of their own: any secret it accepts is the main one.
  const release = await readRelease(base, http);
  return release.kind === "unreachable" ? "unknown" : release.kind === "failed" ? "no" : "yes";
}
