// SPDX-License-Identifier: MPL-2.0
// DEV AND ENGINEERING BUILDS ONLY: the engineering Core module and the frozen ADR-0266 plugin corpus, for the plugin settings screen.
// Used by DevApp (?plugins=real) and the engineering entry (main.engineering.tsx). The module and the corpus are found by glob, so a
// build without the engineering module still builds and the page says how to make it. Nothing here is persisted, and no release
// build contains it (the scope release guard refuses this module in any non-dev bundle).
import { instantiateCore, type WasmCore } from "@om/core-wasm";
import type { ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createPluginEngines } from "../../../../packages/om-core-wasm/src/plugins";
import type { PluginsService } from "../../../../packages/om-ui/src/plugins/plugins";
import { createScopeServices, type PluginOffer, type PluginRecord, type PluginSource, type PluginStore } from "../host/scope";

const MODULE = "../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm";
const modules = import.meta.glob<string>("../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm", { query: "?url", import: "default" });
const digests = import.meta.glob<string>("../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm.sha256", { query: "?raw", import: "default" });
const corpora = import.meta.glob<string>("../../../../verification/prototypes/plugins-wire/vectors.json", { query: "?raw", import: "default" });

interface Vector { readonly id: string; readonly value: Record<string, unknown>; readonly wire_hex: string }

export type Missing = "module_missing" | "module_mismatch" | "corpus_missing";
export type Loaded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: Missing };

export interface RealPlugins {
  readonly service: PluginsService;
  /** Puts the publisher's second release (corpus P15) on offer, as a new release from the plugin's source would. */
  readonly offerUpdate: () => void;
}
export type RealPluginsResult = { readonly ok: true; readonly plugins: RealPlugins } | { readonly ok: false; readonly reason: Missing };

/** The two corpus bodies the sample uses, and the plugin's id and approver keys. */
export interface PluginCorpus {
  readonly genesisBody: string;
  readonly updateBody: string;
  readonly pluginId: string;
  readonly approvers: readonly string[];
}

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

/** The engineering module's bytes, refused unless they match the digest the module build wrote beside it. */
export async function loadScopeModule(): Promise<Loaded<ArrayBuffer>> {
  const url = await modules[MODULE]?.();
  const digest = await digests[`${MODULE}.sha256`]?.();
  if (url === undefined || digest === undefined) return { ok: false, reason: "module_missing" };
  const bytes = await (await fetch(url)).arrayBuffer();
  const actual = bytesHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)));
  return actual === digest.trim().split(/\s+/)[0] ? { ok: true, value: bytes } : { ok: false, reason: "module_mismatch" };
}

export async function loadPluginCorpus(): Promise<Loaded<PluginCorpus>> {
  const text = Object.values(corpora)[0];
  if (text === undefined) return { ok: false, reason: "corpus_missing" };
  const corpus = JSON.parse(await text()) as { positive: Vector[] };
  const vector = (id: string) => {
    const found = corpus.positive.find((v) => v.id.startsWith(id + "-"));
    if (found === undefined) throw new Error(`missing plugin vector ${id}`);
    return found;
  };
  const genesis = vector("P02");
  const bytesField = (v: unknown) => (v as { $bytes: string }).$bytes;
  return { ok: true, value: {
    genesisBody: signedBody(genesis.wire_hex),
    updateBody: signedBody(vector("P15").wire_hex),
    pluginId: bytesField(genesis.value["2"]),
    approvers: (genesis.value["5"] as Record<string, unknown>[]).map((key) => bytesField(key["0"])),
  } };
}

/** Profile-private, in memory only: an installation lasts until the page closes. */
export class MemoryPluginStore implements PluginStore {
  private readonly records = new Map<string, PluginRecord>();
  load(profileId: ProfileId, id: string) { return Promise.resolve(this.records.get(`${profileId}/${id}`) ?? null); }
  save(profileId: ProfileId, record: PluginRecord) { this.records.set(`${profileId}/${record.pluginId}`, record); return Promise.resolve(); }
  remove(profileId: ProfileId, id: string) { this.records.delete(`${profileId}/${id}`); return Promise.resolve(); }
}

/** One sample plugin on offer. Its trust anchor is the corpus genesis as Core describes it; a real source pins the anchor from where the plugin was found. */
export function samplePluginSource(core: Pick<WasmCore, "call">, ctx: ProfileExecutionContext, corpus: PluginCorpus): { readonly source: PluginSource; readonly offerUpdate: () => void } {
  const described = createPluginEngines(core, ctx).describe(corpus.genesisBody);
  if ("refused" in described) throw new Error(`Core could not describe the sample plugin: ${described.refused}`);
  const { hash: anchor } = described;
  let control = corpus.genesisBody;
  const source = (): PluginOffer => ({
    pluginId: corpus.pluginId, name: "Note tools", publisher: "Example Studio", anchor, control, approvers: corpus.approvers, origins: [],
  });
  return { source, offerUpdate: () => { control = corpus.updateBody; } };
}

/** The dev gallery's standalone page: a fresh Core instance and one identity, nothing else. */
export async function loadRealPlugins(): Promise<RealPluginsResult> {
  const module = await loadScopeModule();
  if (!module.ok) return module;
  const corpus = await loadPluginCorpus();
  if (!corpus.ok) return corpus;
  const core = await instantiateCore(module.value);
  core.call({ cmd: "init", home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] } });
  const ctx = core.call({ cmd: "open_profile", profileId: "dev-plugins", records: [] }) as ProfileExecutionContext;
  const { source, offerUpdate } = samplePluginSource(core, ctx, corpus.value);
  // Same origin as the app: this page has no separate site for plugin frames, so content permissions stay off and say why.
  const { plugins } = createScopeServices({ ctx, enabled: true, loaded: { core, plugins: { source, store: new MemoryPluginStore(), siteIsolation: false } } });
  if (plugins === undefined) throw new Error("plugin settings were not composed");
  return { ok: true, plugins: { service: plugins, offerUpdate } };
}
