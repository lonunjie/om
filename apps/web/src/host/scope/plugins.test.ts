// SPDX-License-Identifier: MPL-2.0
// The plugin settings host over the real engineering Core module and the frozen ADR-0266 control corpus.
// Build the module with pnpm --filter @om/core-wasm build:wasm:scope before running this suite.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { instantiateCore } from "@om/core-wasm";
import { asProfileGeneration, asProfileId, captureProfileContext, type ProfileExecutionContext, type ProfileId } from "@om/platform-api";
import { beforeEach, describe, expect, it } from "vitest";
import { createPluginEngines } from "../../../../../packages/om-core-wasm/src/plugins";
import { pluginErrorCode, type PluginSettingsView } from "../../../../../packages/om-ui/src/plugins/plugins";
import { createScopeServices } from "./index";
import { createPluginsService, type PluginOffer, type PluginRecord, type PluginStore } from "./plugins";

const wasm = new URL("../../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm", import.meta.url);
const repo = new URL("../../../../../", import.meta.url);

type FixtureValue = number | boolean | string | FixtureMap | FixtureValue[];
interface FixtureMap { [key: string]: FixtureValue }
interface Vector { readonly id: string; readonly value: FixtureMap; readonly wire_hex: string }
const corpus = JSON.parse(readFileSync(new URL("verification/prototypes/plugins-wire/vectors.json", repo), "utf8")) as {
  positive: Vector[]; negative: Vector[];
};

function vector(id: string): Vector {
  const found = corpus.positive.find((v) => v.id.startsWith(id + "-"));
  if (!found) throw new Error(`Missing plugin vector ${id}`);
  return found;
}

/** The body at key 1 of the corpus's two-entry SignedEnvelope. */
function body(v: Vector): string {
  const bytes = Buffer.from(v.wire_hex, "hex");
  const header = bytes.readUInt8(2);
  const size = header < 0x58 ? 0 : 1 << (header - 0x58);
  const length = size === 0 ? header - 0x40 : bytes.readUIntBE(3, size);
  return bytes.subarray(3 + size, 3 + size + length).toString("hex");
}

function cborHeader(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  const size = n <= 0xff ? 1 : n <= 0xffff ? 2 : 4;
  const out = Buffer.alloc(1 + size);
  out[0] = (major << 5) | (size === 1 ? 24 : size === 2 ? 25 : 26);
  out.writeUIntBE(n, 1, size);
  return out;
}

function controlHash(bodyHex: string): string {
  const label = Buffer.from("OM-PLUGIN-CONTROL-HASH-v1");
  const bodyBytes = Buffer.from(bodyHex, "hex");
  return createHash("sha256").update(Buffer.concat([
    cborHeader(4, 2), cborHeader(3, label.length), label, cborHeader(2, bodyBytes.length), bodyBytes,
  ])).digest("hex");
}

const bytesField = (v: FixtureValue | undefined) => (v as { $bytes: string }).$bytes;
const genesis = vector("P02");
const genesisBody = body(genesis);
const updateBody = body(vector("P15"));
const revocation = body(vector("P19"));
const pluginId = bytesField(genesis.value["2"]);
const publishers = (genesis.value["5"] as FixtureMap[]).map((key) => bytesField(key["0"]));

class MemoryStore implements PluginStore {
  readonly records = new Map<string, PluginRecord>();
  load(profileId: ProfileId, id: string) { return Promise.resolve(this.records.get(`${profileId}/${id}`) ?? null); }
  save(profileId: ProfileId, record: PluginRecord) { this.records.set(`${profileId}/${record.pluginId}`, record); return Promise.resolve(); }
  remove(profileId: ProfileId, id: string) { this.records.delete(`${profileId}/${id}`); return Promise.resolve(); }
}

function offerOf(control: string): PluginOffer {
  return {
    pluginId, name: "Note tools", publisher: "Example Studio", anchor: controlHash(genesisBody), control,
    approvers: publishers, origins: [],
  };
}

function intentOf(view: PluginSettingsView, kind: "install" | "update") {
  const action = view.releaseReview?.action;
  if (action?.availability !== "ready" || action.intent.kind !== kind) throw new Error(`expected a ready ${kind}`);
  return action.intent;
}

describe.skipIf(!existsSync(wasm))("plugin settings over the real Core", () => {
  let ctx: ProfileExecutionContext;
  let core: Awaited<ReturnType<typeof instantiateCore>>;
  let store: MemoryStore;
  let offer: PluginOffer;

  function service(siteIsolation = true) {
    return createPluginsService({
      ctx, engines: createPluginEngines(core, ctx), source: () => offer, store, siteIsolation,
    });
  }

  beforeEach(async () => {
    core = await instantiateCore(readFileSync(wasm));
    core.call({ cmd: "init", home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] } });
    ctx = core.call({ cmd: "open_profile", profileId: "plugin-host", records: [] }) as ProfileExecutionContext;
    store = new MemoryStore();
    offer = offerOf(genesisBody);
  });

  it("reviews, installs, follows an update, updates and removes through Core", async () => {
    const plugins = service();
    const first = await plugins.state();
    expect(first.installation).toBeNull();
    expect(first.releaseReview).toMatchObject({ kind: "install", release: { seq: 1 } });
    expect(Object.values(first.releaseReview?.permissions ?? {}).every((p) => p.kind === "disabled")).toBe(true);

    const installed = await plugins.change(intentOf(first, "install"));
    expect(installed.outcome).toEqual({ kind: "Committed" });
    expect(installed.installation?.release.seq).toBe(1);
    expect(installed.installation?.runtime).toEqual({ kind: "active", taint: null, settings: null });
    expect(Object.values(installed.installation?.permissions ?? {}).every((p) => p.kind === "granted")).toBe(true);
    expect(installed.releaseReview).toBeNull();

    offer = offerOf(updateBody);
    const offered = await plugins.state();
    expect(offered.installation?.release.seq).toBe(1);
    expect(offered.releaseReview).toMatchObject({
      kind: "update", release: { seq: 2 }, carry: { disabledUntilGranted: ["ui.message_action"] },
    });
    const updated = await plugins.change(intentOf(offered, "update"));
    expect(updated.outcome).toEqual({ kind: "Committed" });
    expect(updated.installation?.release.seq).toBe(2);
    expect(updated.installation?.permissions["ui.message_action"])
      .toEqual({ kind: "disabled", reason: "approval_required" });

    const removed = await plugins.change({ kind: "remove", target: `${pluginId}:installation` });
    expect(removed.outcome).toEqual({ kind: "Committed" });
    expect(removed.installation).toBeNull();
    expect(store.records.size).toBe(0);
  });

  it("refuses a stale or invented target and an untrusted anchor", async () => {
    const plugins = service();
    const view = await plugins.state();
    expect((await plugins.change({ kind: "install", target: "00:1" })).outcome)
      .toEqual({ kind: "Rejected", code: pluginErrorCode.releaseNotAuthorized });
    expect((await plugins.change({ kind: "update", target: "anything" })).outcome)
      .toEqual({ kind: "Rejected", code: pluginErrorCode.releaseNotAuthorized });
    offer = { ...offerOf(genesisBody), anchor: "00".repeat(32) };
    const refused = await plugins.change(intentOf(view, "install"));
    expect(refused.outcome).toEqual({ kind: "Rejected", code: pluginErrorCode.releaseNotAuthorized });
    expect(refused.installation).toBeNull();
    expect(store.records.size).toBe(0);
  });

  it("shows a revoked release and keeps the user's install across a restart", async () => {
    const plugins = service();
    await plugins.change(intentOf(await plugins.state(), "install"));
    offer = offerOf(updateBody);
    await plugins.state();
    offer = offerOf(revocation);
    const restarted = service();
    const view = await restarted.state();
    expect(view.installation?.runtime).toEqual({ kind: "revoked" });
    expect(view.releaseReview).toMatchObject({ kind: "update", release: { seq: 2 } });
  });

  it("keeps content capabilities off without site isolation and revokes grants on request", async () => {
    const plugins = service(false);
    const view = await plugins.change(intentOf(await plugins.state(), "install"));
    const requested = view.installation?.release.requested ?? [];
    expect(requested.length).toBeGreaterThan(0);
    for (const cap of requested.filter((c) => c.startsWith("content."))) {
      expect(view.installation?.permissions[cap]).toEqual({ kind: "disabled", reason: pluginErrorCode.hostPolicyDenied });
    }
    const revoked = await plugins.change({ kind: "revoke", target: `${pluginId}:grants` });
    expect(revoked.outcome).toEqual({ kind: "Committed" });
    expect(revoked.installation?.actions.map((a) => a.availability === "ready" ? a.intent.kind : a.kind)).toEqual(["remove"]);
  });

  it("refuses sends and plugin UI until the frame runtime exists", async () => {
    const plugins = service();
    await plugins.change(intentOf(await plugins.state(), "install"));
    expect((await plugins.change({ kind: "confirm_send", target: "send-1" })).outcome)
      .toEqual({ kind: "Rejected", code: pluginErrorCode.hostPolicyDenied });
    expect((await plugins.change({ kind: "ui_interaction", target: "t", nodeId: "n", event: "activate" })).outcome)
      .toEqual({ kind: "Rejected", code: pluginErrorCode.hostPolicyDenied });
  });

  it("is composed only when the engineering entry supplies plugins", () => {
    const off = createScopeServices({ ctx, enabled: false, loaded: { core, plugins: { source: () => offer, store, siteIsolation: true } } });
    expect(off.plugins).toBeUndefined();
    const on = createScopeServices({ ctx, enabled: true, loaded: { core, plugins: { source: () => offer, store, siteIsolation: true } } });
    expect(on.plugins).toBeDefined();
    const other = captureProfileContext(asProfileId("other"), asProfileGeneration("g"));
    expect(createScopeServices({ ctx: other, enabled: true, loaded: { core } }).plugins).toBeUndefined();
  });
});
