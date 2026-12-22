import { describe, expect, it } from "vitest";
import type { HostBridge } from "./bridge";
import { takeHostShare } from "./share";

const host = (answers: Record<string, () => Record<string, unknown>>) => {
  const ops: string[] = [];
  const bridge: HostBridge = {
    request: (op) => { ops.push(op); try { return Promise.resolve(answers[op]?.() ?? {}); } catch (e) { return Promise.reject(e instanceof Error ? e : new Error(String(e))); } },
    on: () => () => undefined,
  };
  return { bridge, ops };
};

describe("reading a share from the Android host (ADR-0364)", () => {
  it("answers null when nothing waits", async () => {
    expect(await takeHostShare(host({}).bridge)).toBeNull();
  });
  it("joins the pieces of each file and then releases the share", async () => {
    const pieces = [{ data: btoa("he"), done: false }, { data: btoa("y"), done: true }];
    const h = host({ "share.take": () => ({ pending: true, text: "t", skipped: 1, files: [{ name: "a", type: "text/plain" }] }), "share.read": () => pieces.shift() ?? {} });
    const got = await takeHostShare(h.bridge);
    expect(got).toMatchObject({ title: "", text: "t", skipped: 1 });
    expect(new TextDecoder().decode(await got?.files[0]?.bytes())).toBe("hey");
    expect(h.ops.at(-1)).toBe("share.done");
  });
  it("counts a file the host cannot read as left out", async () => {
    const h = host({ "share.take": () => ({ pending: true, files: [{ name: "a" }] }), "share.read": () => { throw new Error("failed"); } });
    expect(await takeHostShare(h.bridge)).toMatchObject({ files: [], skipped: 1 });
  });
});
