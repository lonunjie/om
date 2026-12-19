// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { releaseHistoryEngine } from "./historyEngine";

describe("releaseHistoryEngine (ADR-0342)", () => {
  it("offers the engine when the module answers the archive registry", () => {
    const calls: unknown[] = [];
    const engine = releaseHistoryEngine({ call: (input) => { calls.push(input); return { errorCodes: { malformed_request: 1 } }; } });
    expect(engine).toBeDefined();
    expect(calls).toEqual([{ cmd: "portability", request: { op: "registry" } }]);
  });

  it("offers nothing when the module lacks the command or answers something else", () => {
    expect(releaseHistoryEngine({ call: () => { throw new Error("unknown command"); } })).toBeUndefined();
    expect(releaseHistoryEngine({ call: () => ({ refused: "malformed_request" }) })).toBeUndefined();
    expect(releaseHistoryEngine({ call: () => null })).toBeUndefined();
  });
});
