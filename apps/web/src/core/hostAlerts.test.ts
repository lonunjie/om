import { describe, expect, it } from "vitest";
import type { PushClient } from "@om/provider-http";
import type { HostBridge } from "@om/web-platform";
import { createHostAlerts } from "./hostAlerts";

function setup(opts: { permission?: string; profiles?: number; sockets?: number } = {}) {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const bridge: HostBridge = {
    request: (op, args = {}) => { calls.push({ op, args: { ...args } }); return Promise.resolve(op === "alerts.permission" ? { permission: opts.permission ?? "granted" } : {}); },
    on: () => () => undefined,
  };
  const kept = new Map<string, string>();
  let count = opts.sockets ?? 1;
  let hide = (): void => undefined;
  const push = { background: () => Promise.resolve(Array.from({ length: count }, () => ({ url: "wss://h.example/v1/relay/wake", protocols: ["om.relay.wake.v1", "om.q.00"], auth: new Uint8Array([1, 2]) }))) } as unknown as PushClient;
  const alerts = createHostAlerts({
    bridge, provider: { push }, profileCount: () => opts.profiles ?? 1, onHidden: (l) => { hide = l; },
    store: { get: (k) => kept.get(k) ?? null, set: (k, v) => { kept.set(k, v); }, remove: (k) => { kept.delete(k); } },
    text: { title: "OM", body: "New message", listening: "Listening" },
  });
  return { alerts, calls, hide: () => { hide(); }, mailboxes: (n: number) => { count = n; }, ops: () => calls.map((c) => c.op) };
}

describe("alerts in the Android app (ADR-0364)", () => {
  it("is off and silent until turned on; then asks the permission and hands the host the sockets", async () => {
    const h = setup();
    await h.alerts.refresh({ maximum: false });
    expect(h.calls).toEqual([]);
    expect(await h.alerts.enable({ confirmedMaximum: false })).toBe("enabled");
    expect(h.calls[0]).toEqual({ op: "alerts.permission", args: { ask: true } });
    expect(h.calls[1]).toMatchObject({ op: "alerts.start", args: { body: "New message", sockets: [{ auth: "AQI=" }] } });
    expect((await h.alerts.status()).on).toBe(true);
    await h.alerts.disable();
    expect(h.ops().at(-1)).toBe("alerts.stop");
  });
  it("stays off when the permission is refused or there is more than one profile", async () => {
    const refused = setup({ permission: "denied" });
    expect(await refused.alerts.enable({ confirmedMaximum: false })).toBe("denied");
    expect(refused.ops()).toEqual(["alerts.permission"]);
    const two = setup({ profiles: 2 });
    expect(await two.alerts.availability()).toBe("many_profiles");
    expect(await two.alerts.enable({ confirmedMaximum: false })).toBe("unavailable");
    expect(two.calls).toEqual([]);
  });
  it("gives the host the channel pages to look at, and only public ones (ADR-0364 amendment)", async () => {
    const h = setup({ sockets: 0 });
    const watch = { base: "https://poster.example", publication: "a".repeat(64), log: "control", page: 2, etag: "seen", more: true } as const;
    expect(await h.alerts.channels?.set([watch])).toBe(false); // not on yet
    expect(h.calls).toEqual([]);
    h.mailboxes(1);
    await h.alerts.enable({ confirmedMaximum: false });
    h.mailboxes(0);
    expect(await h.alerts.channels?.set([watch, { ...watch, base: "http://10.0.0.1" }])).toBe(true);
    const at = (page: number): string => `https://poster.example/v1/publications/${Buffer.from("a".repeat(64), "hex").toString("base64url")}/control/${String(page)}`;
    expect(h.calls.at(-1)).toMatchObject({ op: "alerts.start", args: { sockets: [], pages: [{ url: at(2), etag: "seen", next: at(3) }] } });
    expect(await h.alerts.channels?.state()).toBe("ready");
    await h.alerts.channels?.set([]);
    expect(h.ops().at(-1)).toBe("alerts.stop");
  });
  it("sends the mailboxes of now when the app leaves the screen", async () => {
    const h = setup();
    await h.alerts.enable({ confirmedMaximum: false });
    h.mailboxes(0);
    h.hide();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.ops().at(-1)).toBe("alerts.stop");
  });
});
