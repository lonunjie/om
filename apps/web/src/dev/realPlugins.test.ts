// SPDX-License-Identifier: MPL-2.0
// The dev page's loader (?plugins=real): finds the engineering module and the corpus by glob and runs the screen's service over them.
// Build the module with pnpm --filter @om/core-wasm build:wasm:scope before running this suite.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginErrorCode, type PluginSettingsView } from "../../../../packages/om-ui/src/plugins/plugins";
import { loadRealPlugins } from "./realPlugins";

const wasm = new URL("../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm", import.meta.url);

function intentOf(view: PluginSettingsView, kind: "install" | "update") {
  const action = view.releaseReview?.action;
  if (action?.availability !== "ready" || action.intent.kind !== kind) throw new Error(`expected a ready ${kind}`);
  return action.intent;
}

describe.skipIf(!existsSync(wasm))("dev plugin page over the real Core", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("installs the sample, keeps content permissions off on one site, and updates when the publisher offers release 2", async () => {
    // The dev server serves the module at a /@fs/ address; here the test reads that file instead.
    // Inside the vitest root it is a root-relative address; outside it, /@fs/ and the absolute path.
    const fileOf = (url: string) => { const path = url.replace(/\?.*$/, ""); return path.startsWith("/@fs/") ? path.slice(4) : join(process.cwd(), path); };
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(new Response(readFileSync(fileOf(url)))));
    const loaded = await loadRealPlugins();
    if (!loaded.ok) throw new Error(loaded.reason);
    const { service, offerUpdate } = loaded.plugins;

    const first = await service.state();
    expect(first.name).toBe("Note tools");
    expect(first.releaseReview).toMatchObject({ kind: "install", release: { seq: 1 } });
    const installed = await service.change(intentOf(first, "install"));
    expect(installed.outcome).toEqual({ kind: "Committed" });
    expect(installed.installation?.runtime).toEqual({ kind: "isolation_unavailable" });
    expect(Object.values(installed.installation?.permissions ?? {})).toContainEqual({ kind: "disabled", reason: pluginErrorCode.hostPolicyDenied });

    offerUpdate();
    const offered = await service.state();
    expect(offered.releaseReview).toMatchObject({ kind: "update", release: { seq: 2 } });
    const updated = await service.change(intentOf(offered, "update"));
    expect(updated.installation?.release.seq).toBe(2);
  });
});
