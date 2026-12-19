// SPDX-License-Identifier: MPL-2.0
// ENGINEERING BUILD ONLY (ADR-0268, ADR-0299). The real app over the engineering Core module, with the in-page loopback provider and
// the scoped services composed for each identity: Settings > Plugins (a sample plugin from the frozen corpus), Settings > Import and export,
// and, in a contact's sheet, "Find each other on the same Wi-Fi" with "Connect now" (ADR-0323, ADR-0325), whose open channel also
// carries messages (ADR-0336), files offered straight from the device (ADR-0339) and typing hints (ADR-0339 amendment). Imported
// dynamically from main.tsx behind a statically dead branch (VITE_OM_SCOPE_ENGINES, refused in any non-dev build), and the scope
// release guard refuses the engineering module in any non-dev bundle, so this can never ship.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ProfileExecutionContext } from "@om/platform-api";
import type { WasmCore } from "@om/core-wasm";
import { createWebPlatform } from "@om/web-platform";
import { browserLanEnvironment, createLanPeer, sha256Hex } from "@om/web-platform/lan";
import { createMemoryProvider, TEST_PROVIDER_MARKER } from "@om/core-wasm/test-support";
import { RealApp, type EngineeringClient, type EngineeringScope, type EngineeringServices } from "../core/RealApp";
import { createScopeServices } from "../host/scope";
import { createIndexedDbCiphertextCache, createLanDirectTransport, createSameWifiServices, type LanDirectTransport } from "../host/lan";
import { QrCode } from "../qr/QrCode";
import { createBrowserFileHost, pickAttachment } from "../core/browserFiles";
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
  // Files offered straight from a device move over the contact's open same-Wi-Fi channel (ADR-0339); one transport for the page.
  const direct = createLanDirectTransport();
  const directDriver = { transport: direct, cache: createIndexedDbCiphertextCache(indexedDB), pickFile: pickAttachment() };
  const engineering: EngineeringScope = {
    module: () => Promise.resolve(module.value),
    services: (core, ctx, client) => composed(core, ctx, client, corpus.value, store, updates, direct),
  };
  app.render(
    <StrictMode>
      <RealApp provider={createMemoryProvider()} pollMs={400} engineering={engineering} directDriver={directDriver} banner={<Banner offerUpdate={() => { for (const offer of updates) offer(); }} />} />
    </StrictMode>,
  );
}

// The local-delivery capability row for the same-Wi-Fi choice. Its probe runs only after Core's per-contact view says the
// choice is available (the conversation is active and the protection is Recommended), so Hardened and Maximum never probe.
const lanPlatform = createWebPlatform();

function composed(core: Pick<WasmCore, "call">, ctx: ProfileExecutionContext, client: EngineeringClient, corpus: PluginCorpus, store: MemoryPluginStore, updates: Set<() => void>, direct: LanDirectTransport): EngineeringServices {
  const { source, offerUpdate } = samplePluginSource(core, ctx, corpus);
  updates.add(offerUpdate);
  const lan = browserLanEnvironment();
  // One site for the app and any plugin frame: content permissions stay off and say why.
  // History export reads this identity's own chats through the public Core queries; files go through the browser's picker and download.
  const { plugins, portability } = createScopeServices({
    ctx, enabled: true, client, loaded: {
      core, plugins: { source, store, siteIsolation: false }, portability: { files: createBrowserFileHost() },
    },
  });
  // Same-Wi-Fi delivery, composed the same way as in release builds (ADR-0343): grants, "Connect now", and on an open channel messages,
  // files offered straight from either device and typing hints.
  const { nearby, typing } = createSameWifiServices({
    core, ctx, client, direct, platform: lanPlatform, newPeer: () => createLanPeer(lan), sha256: sha256Hex,
    renderQr: (code) => <QrCode payload={code} />,
  });
  return {
    ...(plugins === undefined ? {} : { plugins }), ...(portability === undefined ? {} : { portability }), nearby, typing,
  };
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
