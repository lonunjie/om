// The rule of ADR-UIUX-0019: every setting has one registered page, section and tier. A setting rendered without being
// registered, or registered without a valid page or tier, fails here (and the render check in Shell.test.tsx).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { appStrings } from "../copy/en";
import { LEGACY_SETTINGS } from "../route/place";
import { DEFAULT_DISPLAY } from "./displayPrefs";
import { ALL_PAGES, MAIN_LIST, SECTION_ORDER, SECTION_PAGE, SETTINGS_REGISTRY, isRegistered, sectionsOf } from "./settingsRegistry";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "node_modules" && name !== "dist") out.push(...sources(path)); }
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Every key a component tags a rendered setting with: `data-setting="key"`, or `setting="key"` handed to a helper that tags it. */
function taggedKeys(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of [...sources(join(ROOT, "apps/web/src")), ...sources(join(ROOT, "packages/om-ui/src"))]) {
    for (const m of readFileSync(file, "utf8").matchAll(/\b(?:data-)?setting="([^"]+)"/g)) found.set(m[1] ?? "", file);
  }
  return found;
}

describe("the settings registry (ADR-UIUX-0019)", () => {
  it("has seven main-list pages, plus Profile and Advanced, and every section on exactly one of them", () => {
    expect(MAIN_LIST).toEqual(["notifications", "privacy", "storage", "devices", "appearance", "beacon", "help"]);
    expect(ALL_PAGES).toEqual(["profile", ...MAIN_LIST, "advanced"]);
    for (const section of SECTION_ORDER) expect(ALL_PAGES).toContain(SECTION_PAGE[section]);
    expect(ALL_PAGES.flatMap(sectionsOf).sort()).toEqual([...SECTION_ORDER].sort());
  });

  it("gives every entry a unique key, a page, a section on that page, a tier of 1 to 4, an owning decision and search words", () => {
    const keys = SETTINGS_REGISTRY.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of SETTINGS_REGISTRY) {
      expect(ALL_PAGES, e.key).toContain(e.page);
      expect(SECTION_PAGE[e.section], e.key).toBe(e.page);
      expect([1, 2, 3, 4], e.key).toContain(e.tier);
      expect(e.key.startsWith(`${e.page}.`), e.key).toBe(true);
      expect(["setting", "action"], e.key).toContain(e.kind);
      if (e.kind === "setting") expect("default" in e, `${e.key} has no default`).toBe(true);
      expect(appStrings.settingsWords[e.key].trim(), e.key).not.toBe("");
      const adr = /^ADR-UIUX-(\d{4})$/.exec(e.adr);
      const dir = adr === null ? join(ROOT, "decisions") : join(ROOT, "docs/ux-design/design-decisions");
      expect(readdirSync(dir).some((f) => f.startsWith(`${e.adr}-`)), `${e.key}: no decision ${e.adr}`).toBe(true);
    }
  });

  it("gives every page and every section at least one registered entry, and every page a title and hint without a full stop", () => {
    for (const page of ALL_PAGES) {
      const c = appStrings.settingsPages[page];
      expect(c.title.endsWith("."), page).toBe(false);
      expect(c.hint.endsWith("."), page).toBe(false);
      expect(`${c.title} ${c.hint}`).not.toMatch(/\b(?:relay|Worker|Home)\b/);
    }
    for (const section of SECTION_ORDER) expect(SETTINGS_REGISTRY.some((e) => e.section === section), section).toBe(true);
  });

  it("fails on a setting that is rendered but not registered", () => {
    const tagged = taggedKeys();
    expect(tagged.size).toBeGreaterThan(0);
    for (const [key, file] of tagged) expect(isRegistered(key), `${key} is rendered in ${file} but not registered`).toBe(true);
  });

  it("tags every registered setting where it is rendered", () => {
    const tagged = taggedKeys();
    for (const e of SETTINGS_REGISTRY) expect(tagged.has(e.key), `${e.key} is registered but never rendered with its tag`).toBe(true);
  });

  it("keeps Tier 3 on Advanced only, Advanced to Tier 3, and at most five Tier 1 entries on a page", () => {
    for (const e of SETTINGS_REGISTRY) expect(e.tier === 3, e.key).toBe(e.page === "advanced");
    for (const page of ALL_PAGES) expect(SETTINGS_REGISTRY.filter((e) => e.page === page && e.tier === 1).length, page).toBeLessThanOrEqual(5);
  });

  it("names every entry in everyday words, without a full stop", () => {
    for (const e of SETTINGS_REGISTRY) {
      const name = appStrings.settingsNames[e.key];
      expect(name.trim(), e.key).not.toBe("");
      expect(name.endsWith("."), e.key).toBe(false);
      expect(name, e.key).not.toMatch(/\b(?:relay|Worker|Home)\b/);
    }
  });

  it("registers each stored display preference with its real default", () => {
    const key: Readonly<Record<keyof typeof DEFAULT_DISPLAY, string>> = { appearance: "appearance.theme", textSize: "appearance.textSize", density: "appearance.density", motion: "appearance.motion", feel: "appearance.feel", wallpaper: "appearance.wallpaper", tabs: "appearance.tabs" };
    for (const [pref, value] of Object.entries(DEFAULT_DISPLAY)) {
      const entry = SETTINGS_REGISTRY.find((e) => e.key === key[pref as keyof typeof DEFAULT_DISPLAY]);
      expect(entry && "default" in entry ? entry.default : undefined, pref).toBe(Array.isArray(value) && value.length === 0 ? "none" : value);
    }
  });

  it("sends every old Settings address to the page that holds its section", () => {
    for (const [path, to] of Object.entries(LEGACY_SETTINGS)) {
      expect(SECTION_PAGE[to.section], path).toBe(to.page);
    }
  });
});
