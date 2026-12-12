// SPDX-License-Identifier: MPL-2.0
// DEV HARNESS ONLY: the plugin settings screen over the real engineering Core module and the frozen ADR-0266 control corpus.
// Reached only from DevApp with ?plugins=real. The module and the corpus are found by glob, so a build without the engineering
// module still builds and the page says how to make it. Nothing here is persisted, and the release build never contains it.
import { instantiateCore } from "@om/core-wasm";
import type { ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createPluginEngines } from "../../../../packages/om-core-wasm/src/plugins";
import type { PluginsService } from "../../../../packages/om-ui/src/plugins/plugins";
import { createScopeServices, type PluginOffer, type PluginRecord, type PluginStore } from "../host/scope";

const modules = import.meta.glob<string>("../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm", { query: "?url", import: "default" });
const corpora = import.meta.glob<string>("../../../../verification/prototypes/plugins-wire/vectors.json", { query: "?raw", import: "default" });

interface Vector { readonly id: string; readonly value: Record<string, unknown>; readonly wire_hex: string }

export interface RealPlugins {
  readonly service: PluginsService;
  /** Puts the publisher's second release (corpus P15) on offer, as a new release from the plugin's source would. */
  readonly offerUpdate: () => void;
}

export type RealPluginsResult = { readonly ok: true; readonly plugins: RealPlugins } | { readonly ok: false; readonly reason: "module_missing" | "corpus_missing" };

const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
const bytesHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The body at key 1 of the corpus's two-entry SignedEnvelope (a CBOR byte string right after the map and key headers). */
function signedBody(wireHex: string): string {
  const bytes = hexBytes(wireHex);
  const header = bytes[2] ?? 0;
  const size = header < 0x58 ? 0 : 1 << (header - 0x58);
  let length = header - 0x40;
  if (size > 0) { length = 0; for (let i = 0; i < size; i++) length = length * 256 + (bytes[3 + i] ?? 0); }
  return bytesHex(bytes.subarray(3 + size, 3 + size + length));
}

class MemoryStore implements PluginStore {
  private readonly records = new Map<string, PluginRecord>();
  load(profileId: ProfileId, id: string) { return Promise.resolve(this.records.get(`${profileId}/${id}`) ?? null); }
  save(profileId: ProfileId, record: PluginRecord) { this.records.set(`${profileId}/${record.pluginId}`, record); return Promise.resolve(); }
  remove(profileId: ProfileId, id: string) { this.records.delete(`${profileId}/${id}`); return Promise.resolve(); }
}

export async function loadRealPlugins(): Promise<RealPluginsResult> {
  const moduleUrl = Object.values(modules)[0];
  if (moduleUrl === undefined) return { ok: false, reason: "module_missing" };
  const corpusText = Object.values(corpora)[0];
  if (corpusText === undefined) return { ok: false, reason: "corpus_missing" };
  const corpus = JSON.parse(await corpusText()) as { positive: Vector[] };
  const vector = (id: string) => {
    const found = corpus.positive.find((v) => v.id.startsWith(id + "-"));
    if (found === undefined) throw new Error(`missing plugin vector ${id}`);
    return found;
  };
  const genesis = vector("P02");
  const genesisBody = signedBody(genesis.wire_hex);
  const updateBody = signedBody(vector("P15").wire_hex);
  const bytesField = (v: unknown) => (v as { $bytes: string }).$bytes;
  const pluginId = bytesField(genesis.value["2"]);
  const approvers = (genesis.value["5"] as Record<string, unknown>[]).map((key) => bytesField(key["0"]));

  const core = await instantiateCore(await (await fetch(await moduleUrl())).arrayBuffer());
  core.call({ cmd: "init", home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] } });
  const ctx = core.call({ cmd: "open_profile", profileId: "dev-plugins", records: [] }) as ProfileExecutionContext;

  // The sample's trust anchor is the corpus genesis itself; a real source pins it from the place the plugin was found.
  const described = createPluginEngines(core, ctx).describe(genesisBody);
  if ("refused" in described) throw new Error(`Core could not describe the sample plugin: ${described.refused}`);
  const anchor = described.hash;
  let control = genesisBody;
  const offer = (): PluginOffer => ({ pluginId, name: "Note tools", publisher: "Example Studio", anchor, control, approvers, origins: [] });

  // Same origin as the app: this page has no separate site for plugin frames, so content permissions stay off and say why.
  const { plugins } = createScopeServices({ ctx, enabled: true, loaded: { core, plugins: { source: offer, store: new MemoryStore(), siteIsolation: false } } });
  if (plugins === undefined) throw new Error("plugin settings were not composed");
  return { ok: true, plugins: { service: plugins, offerUpdate: () => { control = updateBody; } } };
}
