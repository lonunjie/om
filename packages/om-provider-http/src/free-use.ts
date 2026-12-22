// SPDX-License-Identifier: MPL-2.0
// Today's use of the owner's own Beacon against its free daily allowance (ADR-0356), read with the admission secret this device holds for
// it, like the media setting. A device without that secret (not the one that set the Beacon up, a guest, or a build-default Beacon) never asks.
import { USAGE_PATH, parseUsageState, type ProviderUsageState } from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";

/** `unavailable`: no admission secret here, or this Beacon does not count its use (`not_found`). `failed`: anything else, an unreadable answer included. */
export type FreeUseResult = { readonly kind: "ok"; readonly usage: ProviderUsageState } | { readonly kind: "unavailable" } | { readonly kind: "failed" };

const MAX_REPLY_BYTES = 4096;

export async function readFreeUse(base: string, http: HttpOptions): Promise<FreeUseResult> {
  if (http.admission === undefined) return { kind: "unavailable" };
  const r = await exchange(http, `${base}${USAGE_PATH}`, { method: "GET", maxReplyBytes: MAX_REPLY_BYTES });
  if (r.kind === "home") return r.error.name === "not_found" ? { kind: "unavailable" } : { kind: "failed" };
  if (r.kind !== "ok") return { kind: "failed" };
  try {
    const usage = parseUsageState(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)));
    return usage.state === "unknown" ? { kind: "failed" } : { kind: "ok", usage };
  } catch { return { kind: "failed" }; }
}

/** The share of the free allowance used today, the worst daily metric deciding, as a whole percent (0 to 100, rounded down; 100 once one is at its ceiling). Stored data does not reset daily, so it is not part of it. */
export function freeUsePercent(u: ProviderUsageState): number {
  let worst = 0;
  for (const m of u.metrics) if (m.ceiling > 0 && m.name !== "stored_bytes") worst = Math.max(worst, m.used / m.ceiling);
  return Math.min(100, Math.floor(worst * 100));
}
