// SPDX-License-Identifier: AGPL-3.0-or-later
// A pull request from a fork must never reach a secret: no workflow runs with the base repository's rights on a contributor's code, and a
// workflow that reads secrets does not run on pull requests at all.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = new URL("../../.github/workflows/", import.meta.url).pathname;

describe("workflows and secrets", () => {
  it.each(readdirSync(dir))("%s", (name) => {
    const text = readFileSync(join(dir, name), "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(text).not.toMatch(/pull_request_target|^\s*workflow_run:/m);
    if (/secrets\./.test(text)) expect(text).not.toMatch(/^\s*pull_request:/m);
  });
});
