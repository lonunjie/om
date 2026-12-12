// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { mediaBudgetWith, mediaSettingsStateBody, parseMediaSettings, parseMediaSettingsState } from "./media-settings";

describe("media settings (ADR-0304 rule 4)", () => {
  it("reads only the two choices, with a whole-dollar limit for pay", () => {
    expect(parseMediaSettings({ past_allowance: "end" })).toEqual({ pastAllowance: "end", monthlyLimitUsd: 0 });
    expect(parseMediaSettings({ past_allowance: "pay", monthly_limit_usd: 5 })).toEqual({ pastAllowance: "pay", monthlyLimitUsd: 5 });
    for (const bad of [null, [], {}, { past_allowance: "pay" }, { past_allowance: "pay", monthly_limit_usd: 0 }, { past_allowance: "pay", monthly_limit_usd: 1.5 },
      { past_allowance: "pay", monthly_limit_usd: 10_001 }, { past_allowance: "end", monthly_limit_usd: 3 }, { past_allowance: "end", card: "x" }, { past_allowance: "always" }]) {
      expect(parseMediaSettings(bad)).toBeUndefined();
    }
  });

  it("adds 20 GB per dollar only when paying, and round-trips the Home's reply", () => {
    expect(mediaBudgetWith(900e9, { pastAllowance: "end", monthlyLimitUsd: 0 })).toBe(900e9);
    expect(mediaBudgetWith(900e9, { pastAllowance: "pay", monthlyLimitUsd: 5 })).toBe(1000e9);
    const state = { pastAllowance: "pay" as const, monthlyLimitUsd: 5, usedBytes: 7, budgetBytes: 1000e9, resetsAt: 1_800_000_000 };
    expect(parseMediaSettingsState(JSON.parse(JSON.stringify(mediaSettingsStateBody(state))))).toEqual(state);
    expect(parseMediaSettingsState({ past_allowance: "end", used_bytes: -1, budget_bytes: 1, resets_at: 1 })).toBeUndefined();
  });
});
