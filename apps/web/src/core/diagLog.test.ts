import { describe, expect, it } from "vitest";
import { DIAG_MAX, createDiagLog, diagLines, scrub, whereFrom } from "./diagLog";

const memory = () => { const m = new Map<string, string>(); return { get: () => m.get("k") ?? null, set: (v: string) => { m.set("k", v); }, remove: () => { m.delete("k"); }, raw: () => m.get("k") }; };

describe("the diagnostic log (kept locally, cleaned, never sent)", () => {
  it("cleans an error message of quoted text, links, addresses, keys and long numbers", () => {
    const out = scrub(`Could not send "hello Maria" to maria@example.org via https://beacon.example.workers.dev/x?token=abc at 10.0.0.12, key AbCdEfGhIjKlMnOpQrStUvWx, ref 1234567`);
    expect(out).not.toMatch(/hello|Maria|maria@|https|token|10\.0\.0|AbCdEf|1234567/);
    expect(out).toContain("[address]");
    expect(out).toContain("[link]");
    expect(out.length).toBeLessThanOrEqual(140);
  });

  it("keeps only short plain words, numbers and yes/no as fields, and blanks anything else", () => {
    const store = memory();
    const log = createDiagLog(store, () => new Date("2026-12-21T01:02:03.456Z"));
    log.add("open", { place: "settings/help", n: 3, ok: true, who: "Maria Santos", secret: "a".repeat(30), "bad key": "x" });
    const [e] = log.events();
    expect(e?.at).toBe("2026-12-21T01:02:03Z");
    expect(e?.fields).toEqual({ place: "settings/help", n: 3, ok: true, who: "…", secret: "…" });
    expect(diagLines(log.events())).toEqual(["2026-12-21T01:02:03Z open place=settings/help n=3 ok=true who=… secret=…"]);
    expect(store.raw()).not.toContain("Maria");
  });

  it("keeps the newest events only, survives a reload from its store, and clears", () => {
    const store = memory();
    const log = createDiagLog(store);
    for (let i = 0; i < DIAG_MAX + 20; i++) log.add("online", { i });
    expect(log.events()).toHaveLength(DIAG_MAX);
    expect(log.events()[0]?.fields["i"]).toBe(20);
    expect(createDiagLog(store).events()).toHaveLength(DIAG_MAX);
    log.clear();
    expect(log.events()).toEqual([]);
    expect(store.raw()).toBeUndefined();
  });

  it("cleans an error's message and keeps only the file name and line of where it came from", () => {
    const log = createDiagLog(memory());
    log.add("error", { name: "TypeError", message: "Cannot read 'Maria' of undefined", where: whereFrom("TypeError: x\n    at f (https://om.example/assets/index-Ab12Cd.js:1:2345)") ?? "" });
    expect(log.events()[0]?.fields).toEqual({ name: "TypeError", message: "Cannot read … of undefined", where: "index-Ab12Cd.js:1" });
  });
});
