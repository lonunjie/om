// SPDX-License-Identifier: MPL-2.0
// Device admissions from the client's side (ADR-0377): only this device's own Beacon is asked, only with its own secret, and only a hash is sent.
import { describe, expect, it } from "vitest";
import { ADMISSION_HEADER, HomeError, admissionHash, encodeHomeError, toBase64Url } from "@om/home-wire";
import { createHomesProvider, createHttpProvider, createMemorySecretStore, holdsMainAdmission, newDeviceAdmission, parseProviderUrl, pendingAdmissionHash, probeHome, readAdmission } from "./index";

const secret = new Uint8Array(32).fill(7);
const HASH = "c3".repeat(32);
const urlOf = (i: RequestInfo | URL): string => (typeof i === "string" ? i : i instanceof URL ? i.href : i.url);
const typed = (name: ConstructorParameters<typeof HomeError>[0], status = 400): Response => new Response(encodeHomeError(new HomeError(name)) as BodyInit, { status, headers: { "content-type": "application/cbor" } });

function client(base: string, answer: () => Response) {
  const seen: { method: string; url: string; admission: string | null; body: string }[] = [];
  const config = parseProviderUrl(base);
  if (!config) throw new Error("bad url");
  const provider = createHttpProvider({
    config, secrets: createMemorySecretStore(), timeoutMs: 1000, admission: secret,
    fetch: (i, init) => {
      seen.push({ method: init?.method ?? "GET", url: urlOf(i), admission: new Headers(init?.headers).get(ADMISSION_HEADER), body: init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "" });
      return Promise.resolve(answer());
    },
  });
  return { provider, seen };
}
const admit = { call: "admit_device", relayUri: "https://mine.example/", admissionHash: HASH } as const;
const remove = { call: "remove_device_admission", relayUri: "https://mine.example/", admissionHash: HASH } as const;

describe("device admissions", () => {
  it("asks its own Beacon with its own secret, and sends only the hash", async () => {
    const { provider, seen } = client("https://mine.example", () => new Response(null, { status: 204 }));
    expect(await provider.perform(admit)).toEqual({ result: "ok" });
    expect(await provider.perform(remove)).toEqual({ result: "ok" });
    const mine = toBase64Url(secret);
    expect(seen).toEqual([
      { method: "POST", url: "https://mine.example/v1/devices", admission: mine, body: JSON.stringify({ admission_hash: HASH }) },
      { method: "DELETE", url: `https://mine.example/v1/devices/${HASH}`, admission: mine, body: "" },
    ]);
  });

  it("asks nothing of another Beacon, and nothing with a malformed hash", async () => {
    const { provider, seen } = client("https://mine.example", () => new Response(null, { status: 204 }));
    expect(await provider.perform({ ...admit, relayUri: "https://other.example/" })).toEqual({ result: "err", error: { kind: "rejected", reason: "unsupported" } });
    expect(await provider.perform({ ...admit, admissionHash: "../queues" })).toEqual({ result: "err", error: { kind: "rejected", reason: "invalid" } });
    expect(seen).toEqual([]);
  });

  it("with several Beacons, the one the call names is asked", async () => {
    const one = client("https://mine.example", () => new Response(null, { status: 204 }));
    const two = client("https://second.example", () => new Response(null, { status: 204 }));
    const both = createHomesProvider([one.provider, two.provider], []);
    expect(await both.perform({ ...admit, relayUri: "https://second.example/" })).toEqual({ result: "ok" });
    expect([one.seen.length, two.seen.length]).toEqual([0, 1]);
  });

  it("an older Beacon, a device without the main secret and a full Beacon are told apart", async () => {
    const ask = (r: () => Response) => client("https://mine.example", r).provider.perform(admit);
    expect(await ask(() => typed("not_found", 404))).toEqual({ result: "err", error: { kind: "not_found" } });
    expect(await ask(() => typed("unauthorized", 401))).toEqual({ result: "err", error: { kind: "rejected", reason: "unauthorized" } });
    expect(await ask(() => typed("quota", 429))).toEqual({ result: "err", error: { kind: "rejected", reason: "quota" } });
  });

  it("a new device's secret is new each time, bound to one address, and leaves a setup value alone", async () => {
    const store = createMemorySecretStore();
    const setup = await pendingAdmissionHash(store);
    const first = await newDeviceAdmission(store, "https://mine.example");
    expect(await admissionHash((await readAdmission(store, "https://mine.example")) ?? new Uint8Array(0))).toBe(first);
    expect(await newDeviceAdmission(store, "https://mine.example")).not.toBe(first);
    expect(await readAdmission(store, "https://other.example")).toBeUndefined();
    expect(first).not.toBe(setup);
    expect(await pendingAdmissionHash(store)).toBe(setup);
  });

  it("knows the main secret from a device's own, and does not guess", async () => {
    const holds = (answers: Record<string, () => Response>) => holdsMainAdmission("https://mine.example", {
      timeoutMs: 1000, admission: secret,
      fetch: (i) => { const a = answers[new URL(urlOf(i)).pathname]; return a === undefined ? Promise.reject(new TypeError("down")) : Promise.resolve(a()); },
    });
    expect(await holds({ "/v1/devices": () => new Response('{"devices":[]}') })).toBe("yes");
    expect(await holds({ "/v1/devices": () => typed("unauthorized", 401) })).toBe("no");
    expect(await holds({})).toBe("unknown");
    expect(await holds({ "/v1/devices": () => typed("not_found", 404), "/v1/relay/release": () => new Response('{"version":"0.5.0"}') })).toBe("yes");
    expect(await holds({ "/v1/devices": () => typed("not_found", 404), "/v1/relay/release": () => typed("unauthorized", 401) })).toBe("no");
  });

  it("the probe says whether a Beacon can serve another device", async () => {
    const doc = (features: string[]) => ({ schema_version: 1, provider_id: "b", provider_kinds: ["relay"], features, api_versions: ["1"], health: "healthy" });
    const probe = (features: string[]) => probeHome("https://mine.example", { fetch: () => Promise.resolve(new Response(JSON.stringify(doc(features)))) });
    expect(await probe(["om.admission.v1", "om.devices.v1"])).toMatchObject({ admission: true, devices: true });
    expect(await probe(["om.admission.v1"])).toMatchObject({ admission: true, devices: false }); // relay 0.5.0
  });
});
