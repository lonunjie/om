// SPDX-License-Identifier: MPL-2.0
// ENGINEERING BUILD ONLY (ADR-0268, ADR-0299). The real app over the engineering Core module, with the in-page loopback provider and
// the scoped services composed for each identity: Settings > Plugins (a sample plugin from the frozen corpus) and Settings > Import and export. Imported
// dynamically from main.tsx behind a statically dead branch (VITE_OM_SCOPE_ENGINES, refused in any non-dev build), and the scope
// release guard refuses the engineering module in any non-dev bundle, so this can never ship.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CoreClient, ProfileExecutionContext } from "@om/platform-api";
import type { WasmCore } from "@om/core-wasm";
import { createMemoryProvider, TEST_PROVIDER_MARKER } from "@om/core-wasm/test-support";
import { RealApp, type EngineeringScope, type EngineeringServices } from "../core/RealApp";
import { createScopeServices } from "../host/scope";
import { createBrowserFileHost } from "./browserFiles";
import { engineeringProblem } from "./engineeringProblem";
import { MemoryPluginStore, loadPluginCorpus, loadScopeModule, samplePluginSource, type PluginCorpus } from "./realPlugins";
import "./dev.css";

export async function mountEngineering(root: HTMLElement): Promise<void> {
  if (import.meta.env.PROD && import.meta.env.VITE_OM_SCOPE_ENGINES !== "1") throw new Error("engineering entry refused: production build");
  const app = createRoot(root);
  const [module, corpus] = await Promise.all([loadScopeModule(), loadPluginCorpus()]);
  if (!module.ok || !corpus.ok) {
    app.render(<main className="om-dev-fail" role="alert">{engineeringProblem[module.ok ? (corpus.ok ? "corpus_missing" : corpus.reason) : module.reason]}</main>);
    return;
  }
  const updates = new Set<() => void>();
  const store = new MemoryPluginStore();
  const engineering: EngineeringScope = {
    module: () => Promise.resolve(module.value),
    services: (core, ctx, client) => composed(core, ctx, client, corpus.value, store, updates),
  };
  app.render(
    <StrictMode>
      <RealApp provider={createMemoryProvider()} pollMs={400} engineering={engineering} banner={<Banner offerUpdate={() => { for (const offer of updates) offer(); }} />} />
    </StrictMode>,
  );
}

function composed(core: Pick<WasmCore, "call">, ctx: ProfileExecutionContext, client: Pick<CoreClient, "query">, corpus: PluginCorpus, store: MemoryPluginStore, updates: Set<() => void>): EngineeringServices {
  const { source, offerUpdate } = samplePluginSource(core, ctx, corpus);
  updates.add(offerUpdate);
  // One site for the app and any plugin frame: content permissions stay off and say why.
  // History export reads this identity's own chats through the public Core queries; files go through the browser's picker and download.
  const { plugins, portability } = createScopeServices({
    ctx, enabled: true, client, loaded: { core, plugins: { source, store, siteIsolation: false }, portability: { files: createBrowserFileHost() } },
  });
  return { ...(plugins === undefined ? {} : { plugins }), ...(portability === undefined ? {} : { portability }) };
}

function Banner({ offerUpdate }: { readonly offerUpdate: () => void }) {
  const [offered, setOffered] = useState(false);
  return (
    <div className="om-dev-banner" role="note">
      ENGINEERING BUILD, NOT PRODUCTION: engineering Core, sample plugin, loopback provider ({TEST_PROVIDER_MARKER}).{" "}
      <button type="button" disabled={offered} onClick={() => { offerUpdate(); setOffered(true); }}>
        {offered ? "Release 2 offered: reopen Plugins" : "Offer release 2 of the sample plugin"}
      </button>
    </div>
  );
}
