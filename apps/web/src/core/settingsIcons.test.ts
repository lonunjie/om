// ADR-UIUX-0019 amendment (2026-12-21): every row in Settings has its own icon, and the main list sits in three tinted groups.
import { describe, expect, it } from "vitest";
import { HELP_ICONS } from "./HelpScreen";
import { MAIN_LIST } from "./settingsRegistry";
import { PAGE_GROUPS, PAGE_ICON } from "./Shell";
import { SUPPORT_ICONS } from "./SupportScreen";

describe("Settings icons", () => {
  it("never repeat between the main list, the Get help rows and the Help and about rows", () => {
    const all = [...Object.values(PAGE_ICON), ...Object.values(HELP_ICONS), ...Object.values(SUPPORT_ICONS)];
    expect(new Set(all).size).toBe(all.length);
  });
  it("group the seven pages in their own order, each page once", () => {
    expect(PAGE_GROUPS.flat()).toEqual([...MAIN_LIST]);
  });
});
