// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WHATS_NEW, notesFor } from "./whatsNew";

describe("What's new (ADR-UIUX-0019 job 2)", () => {
  it("has plain notes for the version in package.json, each a whole sentence", () => {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as { version: string };
    expect(notesFor(version).length, `add What's new lines for ${version} in src/update/whatsNew.ts`).toBeGreaterThan(0);
    for (const line of Object.values(WHATS_NEW).flat()) {
      expect(line.endsWith("."), line).toBe(true);
      expect(line).not.toMatch(/\b(?:relay|Worker|Home|ADR|commit)\b/);
    }
  });
});
