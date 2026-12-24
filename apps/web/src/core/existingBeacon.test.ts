import { IDBFactory } from "fake-indexeddb";
import { ADMISSION_HEADER, HomeError, admissionHash, encodeHomeError, toBase64Url } from "@om/home-wire";
import { asProfileId } from "@om/platform-api";
import { adoptAdmission, createIndexedDbSecretStore, pendingAdmissionHash, readAdmission } from "@om/provider-http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExistingBeacon, forgetAbandonedBeacon, usesSharedBeacon } from "./existingBeacon";
import { createHomeSettings } from "./homeSettings";
import { resolveProviderChoice, type ProviderEnv } from "./providerConfig";
import { createProfileRegistry } from "./registry";

const BEACON = "https://beacon.example";
function link(address: string): string {
  const bytes = [2, 0, 0, 0, 1, ...new Array<number>(16).fill(9), 32, ...new Array<number>(32).fill(5), 32, ...new Array<number>(32).fill(6), ...new TextEncoder().encode(address)];
  return `om:link/${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}
const urlOf = (i: RequestInfo | URL): string => (typeof i === "string" ? i : i instanceof URL ? i.href : i.url);

/** A Beacon with these features; `main` is the only secret that may list devices. */
function rig(features: string[], main?: Uint8Array) {
  const seen: { path: string; admission: string | null }[] = [];
  const doc = { schema_version: 1, provider_id: "b", provider_kinds: ["relay"], features, api_versions: ["1"], health: "healthy" };
  const fetch: typeof globalThis.fetch = (i, init) => {
    const u = new URL(urlOf(i));
    const admission = new Headers(init?.headers).get(ADMISSION_HEADER);
    seen.push({ path: `${u.origin}${u.pathname}`, admission });
    if (u.pathname.startsWith("/.well-known/")) return Promise.resolve(new Response(JSON.stringify(doc)));
    if (u.pathname === "/v1/devices" && main !== undefined && admission === toBase64Url(main)) return Promise.resolve(new Response('{"devices":[]}'));
    return Promise.resolve(new Response(encodeHomeError(new HomeError("unauthorized")) as BodyInit, { status: 401, headers: { "content-type": "application/cbor" } }));
  };
  const env: ProviderEnv = { indexedDB: new IDBFactory(), fetch };
  const reconnect = vi.fn();
  return { env, seen, reconnect, secrets: createIndexedDbSecretStore(env.indexedDB), s: createExistingBeacon(env, reconnect) };
}
const NEW = ["om.admission.v1", "om.devices.v1"];
const address = async (env: ProviderEnv): Promise<string | undefined> => (await resolveProviderChoice(env))?.config.baseUrl;
let last: ReturnType<typeof rig> | undefined;
const use = (r: ReturnType<typeof rig>) => { last = r; return r; };
afterEach(() => { last?.s.finish(); });

describe("using the Beacon of the person's other device (ADR-0377)", () => {
  it("reads the address from the link, makes a secret of its own, and sends nothing but a question about what the Beacon offers", async () => {
    const { env, seen, s, secrets } = use(rig(NEW));
    expect(await s.open(link(`${BEACON}/`))).toBe("ready");
    expect(seen).toEqual([{ path: `${BEACON}/.well-known/om-provider-capabilities`, admission: null }]);
    expect(await address(env)).toBe(BEACON);
    const secret = await readAdmission(secrets, BEACON);
    expect(s.request()).toEqual({ link: link(`${BEACON}/`), admissionHash: await admissionHash(secret ?? new Uint8Array(0)) });
    expect(await usesSharedBeacon(secrets, BEACON)).toBe(true);
  });

  it("an older Beacon (0.5.0) is named as such, and nothing is stored", async () => {
    const { env, s, secrets } = use(rig(["om.admission.v1"]));
    expect(await s.open(link(BEACON))).toBe("too_old");
    expect(await address(env)).toBeUndefined();
    expect(await readAdmission(secrets, BEACON)).toBeUndefined();
    expect(s.request()).toBeUndefined();
  });

  it("refuses an address the app would refuse anywhere else, without asking it anything", async () => {
    const { s, seen } = use(rig(NEW));
    for (const bad of ["http://beacon.example/", "https://a:b@beacon.example/", "https://beacon.example/?x=1", "nonsense"]) expect(await s.open(link(bad)), bad).toBe("not_a_link");
    expect(seen).toEqual([]);
  });

  it("a Beacon that takes no secret needs no hash", async () => {
    const { s } = use(rig([]));
    expect(await s.open(link(BEACON))).toBe("ready");
    expect(s.request()).toEqual({ link: link(BEACON) });
  });

  it("the device that set this Beacon up keeps its main secret and asks for no admission", async () => {
    const holder = rig(NEW);
    await pendingAdmissionHash(holder.secrets);
    await adoptAdmission(holder.secrets, BEACON);
    const main = await readAdmission(holder.secrets, BEACON);
    const r = rig(NEW, main);
    const { s, secrets } = use({ ...r, secrets: holder.secrets, s: createExistingBeacon({ ...r.env, indexedDB: holder.env.indexedDB }, r.reconnect) });
    expect(await s.open(link(BEACON))).toBe("ready");
    expect(s.request()?.admissionHash).toBeUndefined();
    expect(await readAdmission(secrets, BEACON)).toEqual(main);
    expect(await usesSharedBeacon(secrets, BEACON)).toBe(false);
  });

  it("a page that reloads on the way forgets the Beacon; one with an account keeps it; a deleted account forgets it again", async () => {
    const { env, s, secrets } = use(rig(NEW));
    await s.open(link(BEACON));
    await forgetAbandonedBeacon(env); // the same page load, with the link in hand
    expect(await address(env)).toBe(BEACON);

    const registry = createProfileRegistry(env.indexedDB);
    await registry.add(asProfileId("p"));
    s.finish();
    await forgetAbandonedBeacon(env);
    expect(await address(env)).toBe(BEACON);

    await registry.remove(asProfileId("p"));
    await forgetAbandonedBeacon(env); // the other device removed it, or it was deleted here: this admission is over
    expect(await address(env)).toBeUndefined();
    expect(await usesSharedBeacon(secrets, BEACON)).toBe(false);
  });

  it("a refusal or giving up forgets the Beacon and starts over; the next try makes a new secret", async () => {
    const { env, s, reconnect } = use(rig(NEW));
    await s.open(link(BEACON));
    const first = s.request()?.admissionHash;
    await s.leave();
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(await address(env)).toBeUndefined();
    expect(s.request()).toBeUndefined();
    await s.open(link(BEACON));
    expect(s.request()?.admissionHash).not.toBe(first);
  });

  it("Settings does not ask such a Beacon for what only the main secret may see", async () => {
    const { env, s, seen } = use(rig(NEW));
    await s.open(link(BEACON));
    seen.length = 0;
    const home = createHomeSettings({ env, choice: await resolveProviderChoice(env), provider: null, reconnect: () => undefined });
    expect(await home.media?.read()).toEqual({ kind: "unavailable" });
    expect(await (home as { guests?: { list(): Promise<unknown> } }).guests?.list()).toBe("unavailable");
    expect(seen).toEqual([]);
  });
});
