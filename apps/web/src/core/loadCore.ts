// Loads the real OM Core (crates/om-wasm, compiled to om_wasm.wasm) and starts the runtime over the profile vault.
// Both Core modules are hashed build assets covered by the signed bundle manifest, and the build also compiles their digests into this
// code (src/update/modules.ts): a module is instantiated only when its bytes match.
//
// Groups (ADR-0177, ADR-0187): the groups module (om_wasm_groups.wasm, the same Core plus the group engine) is a second signed asset. It is NOT
// fetched at first load: the base module starts the app, and the groups module is fetched, verified and cached the first time a person
// uses groups (`prepareGroups`), after which the app restarts onto it (a Core instance cannot be swapped under open profiles: every context
// they hold is bound to the instance, D67). A device that has used groups starts on the groups module from then on.
import { createCoreRuntime, instantiateCore, type CoreRuntimeOptions, type Provider, type QueueHost, type WasmCore, type WasmCoreClient } from "@om/core-wasm";
import type { DeviceVault, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import type { ExpressiveHost } from "@om/ui";
import { createEncryptedKv } from "@om/web-platform";
import baseUrl from "@om/core-wasm/om_wasm.wasm?url";
import { loadVerifiedModule, parseModuleTable, type ModuleFailure, type ModuleKind, type ModuleSource, type ModuleTable } from "../update/modules";
import type { PortabilityEngine } from "../../../../packages/om-core-wasm/src/portability";
import { releaseHistoryEngine } from "./historyEngine";
import { CALLS_ON, EXPRESSIVE_MEDIA_ON, GROUP_CALLS_ON, LARGE_ROOMS_ON, LOCAL_DELIVERY_ON, PORTABILITY_ON } from "./canary";
import { carriesSameWifi } from "../host/lan";

const MARK = "om.groups.v1";
const OPEN_NEW = "om.groups.open-new";
const KEPT = "om-lazy-modules-v1";

const store = (): Storage | null => { try { return globalThis.localStorage; } catch { return null; } };
/** True once this device has loaded the groups module (a per-device capability marker; it names nobody and holds no key). */
export const groupsInUse = (): boolean => { try { return store()?.getItem(MARK) === "1"; } catch { return false; } };
const markGroups = (): void => { try { store()?.setItem(MARK, "1"); } catch { /* not remembered: the module is fetched again next time */ } };
/** After the restart, take the person straight back to what they asked for. */
export const rememberOpenNewGroup = (): void => { try { globalThis.sessionStorage.setItem(OPEN_NEW, "1"); } catch { /* the person taps again */ } };
export const takeOpenNewGroup = (): boolean => { try { const v = globalThis.sessionStorage.getItem(OPEN_NEW) === "1"; globalThis.sessionStorage.removeItem(OPEN_NEW); return v; } catch { return false; } };

const table = (): ModuleTable | null => parseModuleTable(typeof __OM_WASM_MODULES__ === "undefined" ? null : __OM_WASM_MODULES__);
const pathOf = (url: string): string => new URL(url, globalThis.location.href).pathname.replace(/^\//, "");

const source = (): ModuleSource => ({
  fetch: (path) => fetch(new URL(path, globalThis.location.origin), { cache: "no-store" }),
  kept: {
    async get(sha256) {
      const c = await globalThis.caches.open(KEPT);
      return (await c.match("/__om-module/" + sha256))?.arrayBuffer();
    },
    async put(sha256, bytes) {
      const c = await globalThis.caches.open(KEPT);
      await c.put("/__om-module/" + sha256, new Response(bytes.slice(0)));
    },
  },
});

const moduleUrl = async (kind: ModuleKind): Promise<string> => (kind === "core" ? baseUrl : (await import("@om/core-wasm/om_wasm_groups.wasm?url")).default);

/** Fetch, verify against this release and keep the groups module. Refuses (never half-loads) on any mismatch. After `ok` the app restarts onto it. */
export async function prepareGroups(): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: ModuleFailure }> {
  let url: string;
  try { url = await moduleUrl("groups"); } catch { return { ok: false, reason: "unavailable" }; }
  const v = await loadVerifiedModule(table(), "groups", pathOf(url), source(), { release: true });
  if (!v.ok) return v;
  markGroups();
  return { ok: true };
}

export type WebCoreClient = WasmCoreClient & {
  readonly describeExpressive?: ExpressiveHost["describe"];
  /** History import and export (ADR-0342): the release module's stateless archive command, when this build offers it and the module
   *  carries it. The engineering entry composes its own over the scope module, so it never gets this one. */
  readonly history?: PortabilityEngine;
  /** Same-Wi-Fi delivery (ADR-0343): the release module's raw instance for the LAN commands, when this build offers it and the module
   *  carries them. The engineering entry composes its own over the scope module, so it never gets this one. */
  readonly sameWifiCore?: Pick<WasmCore, "call">;
  /** How many requests Core still has to get through to a Beacon for this identity: none left means that every notice was handed over. */
  readonly unsent: (ctx: ProfileExecutionContext) => number;
  /** Resolves when the step being saved now, if any, is on disk. After `dispose` nothing new is saved, so the store may then be read by whoever comes next. */
  readonly written: () => Promise<void>;
};

export async function startCore(opts: { readonly vault: DeviceVault; readonly indexedDB: IDBFactory; readonly provider: Provider; readonly pollMs: number | (() => number); /** Direct file transfer: the open same-Wi-Fi channel in release builds (ADR-0343), or the e2e and engineering builds' own. */ readonly directDriver?: CoreRuntimeOptions["directDriver"];
  /** ENGINEERING ENTRY ONLY (ADR-0299): the engineering module's bytes, already checked by that entry. No release entry passes it. */
  readonly engineeringModule?: () => Promise<ArrayBuffer>;
  /** With `engineeringModule`: the raw instance, for the scoped engines. */
  readonly onInstance?: (core: Pick<WasmCore, "call">) => void;
  /** Delivery of large groups through a Beacon's queue (ADR-0332). */
  readonly queue?: QueueHost }): Promise<WebCoreClient> {
  let bytes: ArrayBuffer | undefined;
  let groups = false;
  // Stickers and reactions (ADR-0341): both release modules carry the engine; Core reports it absent in a module without it (the
  // engineering module), and the runtime then keeps it off.
  const expressiveMedia = EXPRESSIVE_MEDIA_ON;
  // The engineering module carries the group engine too (ADR-0299), so that build never restarts onto another module.
  if (opts.engineeringModule !== undefined) { bytes = await opts.engineeringModule(); groups = true; }
  else if (groupsInUse()) {
    // A device that has used groups starts on the groups module. If it cannot be verified now (offline and not kept, or a changed release), the base module
    // starts instead and groups are offered again on demand: chats keep working, nothing unverified is loaded.
    const g = await loadVerifiedModule(table(), "groups", pathOf(await moduleUrl("groups")), source(), { release: true });
    if (g.ok) { bytes = g.value; groups = true; }
  }
  if (bytes === undefined) {
    // Offline-safe: the base module is checked against the digest compiled into this code, without asking the network for the manifest.
    const b = await loadVerifiedModule(table(), "core", pathOf(baseUrl), source(), { release: false });
    if (!b.ok) throw new Error(`core module refused (${b.reason})`);
    bytes = b.value;
  }
  const core = await instantiateCore(bytes);
  if (opts.engineeringModule !== undefined) opts.onInstance?.(core);
  const runtime = await createCoreRuntime({
    core,
    provider: opts.provider,
    storage: (profileId: ProfileId) => createEncryptedKv(opts.vault, { indexedDB: opts.indexedDB }, profileId),
    // No provider adapter exists yet, so no third party can observe anything; the real facts arrive with one.
    home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] },
    pollMs: opts.pollMs,
    // Canary phase (ADR-0340, ADR-0341): calls, group calls, larger Rooms, stickers and reactions are on in production and release builds; dev bundles keep their flags.
    calls: CALLS_ON,
    // Group calls need the groups module, so they count only with it (ADR-0300).
    groupCalls: groups && GROUP_CALLS_ON,
    ...(LARGE_ROOMS_ON ? { largeRooms: true } : {}),
    // Only the engineering entry passes the engineering module (ADR-0299), so only it shows Room topics, services and bridges (ADR-0303).
    ...(opts.engineeringModule === undefined ? {} : { roomScope: true }),
    expressiveMedia,
    ...(expressiveMedia ? {
      lockPackCache: (id, work) => globalThis.navigator.locks.request(`om-pack-cache:${id}`, work),
    } : {}),
    ...(groups ? { groupDriver: opts.queue === undefined ? {} : { queue: opts.queue } } : {}),
    ...(opts.directDriver === undefined ? {} : { directDriver: opts.directDriver }),
  });
  const history = PORTABILITY_ON && opts.engineeringModule === undefined ? releaseHistoryEngine(core) : undefined;
  const sameWifiCore = LOCAL_DELIVERY_ON && opts.engineeringModule === undefined && carriesSameWifi(core) ? core : undefined;
  const unsent = (ctx: ProfileExecutionContext): number => (core.call({ cmd: "net_ops", ctx }) as readonly unknown[]).length;
  // Steps run one at a time, so an empty one ends after the one being saved. It touches neither Core nor the profile it is given.
  const written = (): Promise<void> => runtime.runEngineStep({} as ProfileExecutionContext, () => null).then(() => undefined, () => undefined);
  const extras = { unsent, written, ...(history === undefined ? {} : { history }), ...(sameWifiCore === undefined ? {} : { sameWifiCore }) };
  if (!runtime.expressive.available()) return Object.assign(runtime, extras);
  // The existing bridge exposes a local plan query. Keep the plan inside the host and
  // do not perform its provider call here. The visible Open control uses CoreClient.decode.
  const describeExpressive: ExpressiveHost["describe"] = (ctx, messageId, source) => Promise.resolve().then(() => {
    const result = core.call({ cmd: "expressive_query", ctx, query: { kind: "fetch", messageId, source } }) as {
      readonly altText: string; readonly call?: unknown;
    } | null;
    return result === null ? null : { altText: result.altText, canOpen: result.call !== undefined };
  });
  return Object.assign(runtime, { describeExpressive, ...extras });
}
