// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { localBuildRefusal } from "./local-build-guard.mjs";

describe("local build guard", () => {
  it("refuses an agent and says what to do instead", () => {
    for (const env of [{ CLAUDECODE: "1" }, { CODEX_SANDBOX: "seatbelt" }]) {
      expect(localBuildRefusal("a full test run", env)).toMatch(/verify\.yml[\s\S]*gh run download/);
    }
  });
  it("lets CI, an explicit override and a person's terminal through", () => {
    expect(localBuildRefusal("x", {})).toBeNull();
    expect(localBuildRefusal("x", { CLAUDECODE: "1", CI: "true" })).toBeNull();
    expect(localBuildRefusal("x", { CLAUDECODE: "1", OM_LOCAL_BUILD: "1" })).toBeNull();
  });
});
