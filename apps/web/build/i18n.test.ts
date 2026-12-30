import { describe, expect, it } from "vitest";
import { collect, check, compare, type Strings } from "./i18n.ts";

describe("translation files (ADR-0462)", () => {
  it("have every key of the English copy, and keep its placeholders", () => {
    expect(check()).toEqual([]);
  });
  it("fails on a missing key, an unknown key and a lost placeholder", () => {
    expect(compare("es", { a: "Hi {name}", b: "Bye" }, { a: "Hola", c: "x" })).toEqual(['es: a must keep the placeholders "{name}"', "es: missing key b", "es: unknown key c"]);
  });
  it("refuses a key with two texts", () => {
    const into: Strings = {};
    const problems: string[] = [];
    collect("x.ts", 't("k", "One"); t("k", "Two");', into, problems);
    expect(problems).toHaveLength(1);
  });
});
