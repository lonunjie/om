// SPDX-License-Identifier: MPL-2.0
// The owner's choice past the free media allowance (ADR-0304 rule 4): `GET` / `PUT /v1/media/settings`, owner admission
// only, JSON like the usage document. The setting is a choice and a number; never a card or a Cloudflare credential.

export const MEDIA_SETTINGS_PATH = "/v1/media/settings";
/** Cloudflare Realtime egress after the free allowance: $0.05 per GB, so each US dollar of limit buys 20 GB (ADR-0304). */
export const MEDIA_GB_PER_USD = 20;
/** The largest monthly limit the setting accepts, in whole US dollars. */
export const MEDIA_LIMIT_USD_MAX = 10_000;

/** `end`: large calls end when the free budget is spent (the default). `pay`: they go on, billed to the owner's Cloudflare account, up to `monthlyLimitUsd`. */
export type PastAllowance = "end" | "pay";

export interface MediaSettings { readonly pastAllowance: PastAllowance; readonly monthlyLimitUsd: number }

/** What the Home reports: the setting, this UTC month's media bytes charged, the month's budget with the setting applied, and when the month resets (POSIX seconds). */
export interface MediaSettingsState extends MediaSettings { readonly usedBytes: number; readonly budgetBytes: number; readonly resetsAt: number }

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** A setting as the owner sends it; undefined for anything else. `end` carries a limit of 0. */
export function parseMediaSettings(raw: unknown): MediaSettings | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "past_allowance" && k !== "monthly_limit_usd")) return undefined;
  const choice = o["past_allowance"];
  const limit = o["monthly_limit_usd"] ?? 0;
  if (choice === "end") return limit === 0 ? { pastAllowance: "end", monthlyLimitUsd: 0 } : undefined;
  if (choice === "pay" && isCount(limit) && limit >= 1 && limit <= MEDIA_LIMIT_USD_MAX) return { pastAllowance: "pay", monthlyLimitUsd: limit };
  return undefined;
}

export const mediaSettingsBody = (s: MediaSettings): Record<string, unknown> =>
  s.pastAllowance === "end" ? { past_allowance: "end" } : { past_allowance: "pay", monthly_limit_usd: s.monthlyLimitUsd };

export const mediaSettingsStateBody = (s: MediaSettingsState): Record<string, unknown> => ({
  ...mediaSettingsBody(s), used_bytes: s.usedBytes, budget_bytes: s.budgetBytes, resets_at: s.resetsAt,
});

/** Strict reader of the Home's reply: anything else is undefined, never a guess. */
export function parseMediaSettingsState(raw: unknown): MediaSettingsState | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { used_bytes: used, budget_bytes: budget, resets_at: resets, ...rest } = raw as Record<string, unknown>;
  const s = parseMediaSettings(rest);
  if (s === undefined || !isCount(used) || !isCount(budget) || !isCount(resets)) return undefined;
  return { ...s, usedBytes: used, budgetBytes: budget, resetsAt: resets };
}

/** The month's media budget with the owner's setting applied. */
export const mediaBudgetWith = (baseBytes: number, s: MediaSettings): number =>
  baseBytes + (s.pastAllowance === "pay" ? s.monthlyLimitUsd * MEDIA_GB_PER_USD * 1_000_000_000 : 0);
