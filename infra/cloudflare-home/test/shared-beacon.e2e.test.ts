// SPDX-License-Identifier: AGPL-3.0-or-later
// One Beacon for one person's devices (ADR-0377), end to end: two real Core wasm installs and one locked reference Home. The second device
// never signs in anywhere. It knows the Home's address and a secret it made itself. Needs `make core-wasm` (skipped, loudly, if absent).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asProfileId, deviceLinkBeacon } from "@om/platform-api";
import type { ConfirmationToken, HomeSummary, OutcomeClass, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createCoreRuntime, instantiateCore, type WasmCoreClient } from "@om/core-wasm";
import { createMemoryKv } from "@om/core-wasm/test-support";
import { ADMISSION_HEADER, HomeError, admissionHash, encodeHomeError, encodeQueueCreate, toBase64Url, toHex } from "@om/home-wire";
import { createHttpProvider, createMemorySecretStore, newDeviceAdmission, parseProviderUrl, readAdmission } from "@om/provider-http";
import { startHome, type Home } from "./harness";
import { newCaps, rand } from "./kit";

const WASM = join(import.meta.dirname, "../../../packages/om-core-wasm/dist/om_wasm.wasm");
const present = existsSync(WASM);
if (!present) console.warn("om_wasm.wasm not built: run `make core-wasm`; skipping the shared-Beacon e2e");

const SUMMARY: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;
const main = crypto.getRandomValues(new Uint8Array(32));

interface Sent { readonly method: string; readonly path: string; readonly status: number; readonly admission: string | null; readonly body: string }
interface Device { readonly rt: WasmCoreClient; readonly ctx: ProfileExecutionContext; readonly id: ProfileId; readonly sent: Sent[] }

let home: Home;
beforeAll(async () => { if (present) home = await startHome({ vars: { OM_ADMISSION: await admissionHash(main), OM_ADMISSION_REQUIRED: "1" } }); }, 120_000);
afterAll(async () => { if (present) await home.dispose(); });

/** `old`: the Home answers like relay 0.5.0, which has no such path. */
async function device(name: string, admission: Uint8Array | undefined, old = false): Promise<Device> {
  const config = parseProviderUrl(home.url, { allowLoopbackHttp: true });
  if (!config) throw new Error("bad url");
  const sent: Sent[] = [];
  const logged: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const r = old && url.pathname.startsWith("/v1/devices")
      ? new Response(encodeHomeError(new HomeError("not_found")) as BodyInit, { status: 404, headers: { "content-type": "application/cbor" } })
      : await fetch(input, init);
    sent.push({ method: init?.method ?? "GET", path: url.pathname, status: r.status, admission: new Headers(init?.headers).get(ADMISSION_HEADER), body: init?.body instanceof Uint8Array ? toHex(init.body) : "" });
    return r;
  };
  const provider = createHttpProvider({ config, secrets: createMemorySecretStore(), fetch: logged, timeoutMs: 10_000, allowLoopbackHttp: true, ...(admission === undefined ? {} : { admission }) });
  const kv = createMemoryKv();
  const rt = await createCoreRuntime({ core: await instantiateCore(readFileSync(WASM)), provider, storage: () => kv, home: SUMMARY, autoDrain: false, retryMs: 0 });
  const id = asProfileId(name);
  return { rt, ctx: await rt.openProfile(id), id, sent };
}
async function settle(...ds: Device[]): Promise<void> {
  for (let i = 0; i < 12; i++) for (const d of ds) await d.rt.flush(d.id);
  for (const d of ds) await d.rt.idle();
}
const outcome = async (d: Device, id: string): Promise<OutcomeClass | undefined> => (await d.rt.pendingOperations(d.ctx)).find((o) => o.operationId === id)?.outcome;
async function confirmed(d: Device, intentKind: "ApproveDeviceLink" | "RevokeDevice", target: string): Promise<ConfirmationToken> {
  const id = op(`c-${crypto.randomUUID()}`);
  await d.rt.dispatch({ kind: "IssueConfirmation", ctx: d.ctx, operationId: id, intentKind, target });
  const view = await d.rt.query({ kind: "GetConfirmation", ctx: d.ctx, operationId: id });
  return Object.freeze({ nonce: view?.nonce ?? "" }) as unknown as ConfirmationToken;
}
/** A phone that has only what the link gives it: the address, and a secret it made for it. */
async function ask(laptop: Device, name: string): Promise<{ phone: Device; secret: Uint8Array; requestId: string }> {
  await laptop.rt.dispatch({ kind: "OfferDeviceLink", ctx: laptop.ctx, operationId: op(`${name}-offer`) });
  await settle(laptop);
  const link = (await laptop.rt.query({ kind: "GetLinkOffer", ctx: laptop.ctx, operationId: op(`${name}-offer`) }))?.link ?? "";
  expect(new URL(deviceLinkBeacon(link) ?? "").origin).toBe(new URL(home.url).origin);
  const store = createMemorySecretStore();
  const hash = await newDeviceAdmission(store, home.url);
  const secret = (await readAdmission(store, home.url)) ?? new Uint8Array(0);
  const phone = await device(name, secret);
  await phone.rt.dispatch({ kind: "RequestDeviceLink", ctx: phone.ctx, operationId: op(`${name}-ask`), link, admissionHash: hash });
  await settle(phone, laptop);
  const request = await laptop.rt.query({ kind: "GetLinkRequest", ctx: laptop.ctx, operationId: op(`${name}-offer`) });
  expect(request?.sharesBeacon).toBe(true);
  return { phone, secret, requestId: request?.requestId ?? "" };
}
async function approve(laptop: Device, requestId: string, id: string): Promise<OutcomeClass | undefined> {
  await laptop.rt.dispatch({ kind: "ApproveDeviceLink", ctx: laptop.ctx, operationId: op(id), requestId, confirmation: await confirmed(laptop, "ApproveDeviceLink", requestId) });
  await settle(laptop);
  return outcome(laptop, id);
}
const createQueue = async (secret: Uint8Array): Promise<number> => {
  const c = newCaps();
  return (await home.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", [ADMISSION_HEADER]: toBase64Url(secret) }, body: encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin }) as BodyInit })).status;
};
const queuesMade = (d: Device): number => d.sent.filter((s) => s.path === "/v1/relay/queues" && s.status < 300).length;

describe.skipIf(!present)("a second device on the first one's Beacon", () => {
  it("makes its queues there with no sign-in, receives messages, and is out once it is removed", async () => {
    const laptop = await device("laptop", main);
    await laptop.rt.dispatch({ kind: "CreateIdentityProfile", ctx: laptop.ctx, operationId: op("create"), label: "Alice" });
    await settle(laptop);
    // A friend (on the same Home, to keep the test small) already chats with the account.
    const friend = await device("friend", main);
    await friend.rt.dispatch({ kind: "CreateIdentityProfile", ctx: friend.ctx, operationId: op("f-create"), label: "Bob" });
    await laptop.rt.dispatch({ kind: "CreateInvite", ctx: laptop.ctx, operationId: op("invite") });
    await settle(friend, laptop);
    const invite = await laptop.rt.query({ kind: "GetInvite", ctx: laptop.ctx, operationId: op("invite") });
    await friend.rt.dispatch({ kind: "AcceptInvitation", ctx: friend.ctx, operationId: op("f-accept"), link: invite?.link ?? "" });
    await settle(friend, laptop);
    const [intro] = await laptop.rt.query({ kind: "GetIntroductions", ctx: laptop.ctx });
    await laptop.rt.dispatch({ kind: "AcceptIntroduction", ctx: laptop.ctx, operationId: op("intro"), requestId: intro?.id ?? "" });
    await settle(laptop, friend);
    const say = async (text: string): Promise<void> => {
      const [c] = await friend.rt.query({ kind: "GetConversationList", ctx: friend.ctx });
      await friend.rt.dispatch({ kind: "SendMessage", ctx: friend.ctx, operationId: op(text), conversationId: asConversationId(c?.id ?? ""), draft: { text } });
    };
    await say("before");
    await settle(friend, laptop);

    const { phone, secret, requestId } = await ask(laptop, "phone");
    expect(await createQueue(secret)).toBe(401); // asking admits nobody
    expect(queuesMade(phone)).toBe(0);

    expect(await approve(laptop, requestId, "approve")).toEqual({ kind: "Committed" });
    await settle(phone, laptop, friend);
    expect((await phone.rt.query({ kind: "GetLinkRequest", ctx: phone.ctx, operationId: op("phone-ask") }))?.state).toBe("approved");
    await say("after");
    await settle(friend, laptop, phone, friend, phone);
    expect(queuesMade(phone)).toBeGreaterThan(0);
    for (const d of [laptop, phone]) {
      const [c] = await d.rt.query({ kind: "GetConversationList", ctx: d.ctx });
      const view = await d.rt.query({ kind: "GetConversationView", ctx: d.ctx, conversationId: asConversationId(c?.id ?? "") });
      expect(view.timeline.map((t) => t.text), d.id).toEqual(["before", "after"]);
    }

    // The main secret went only from the laptop to the Beacon's admission header. The phone's went only from the phone, and only its hash was given on.
    const [mainHeader, phoneHeader] = [toBase64Url(main), toBase64Url(secret)];
    expect(phone.sent.some((s) => s.admission === mainHeader)).toBe(false);
    expect(laptop.sent.some((s) => s.admission === phoneHeader)).toBe(false);
    for (const s of [...phone.sent, ...laptop.sent]) for (const x of [main, secret]) expect(s.body.includes(toHex(x)) || s.path.includes(toHex(x))).toBe(false);
    expect(laptop.sent.filter((s) => s.path.startsWith("/v1/devices")).map((s) => [s.method, s.status])).toEqual([["POST", 204]]);

    // Removed from the account on the laptop: the Beacon stops serving it.
    expect(await createQueue(secret)).toBe(204);
    const gone = (await laptop.rt.query({ kind: "GetDevices", ctx: laptop.ctx })).devices.find((d) => !d.isCurrent);
    if (gone === undefined) throw new Error("the phone is not listed");
    await laptop.rt.dispatch({ kind: "RevokeDevice", ctx: laptop.ctx, operationId: op("remove"), deviceId: gone.id, confirmation: await confirmed(laptop, "RevokeDevice", gone.id) });
    await settle(laptop);
    expect(await outcome(laptop, "remove")).toEqual({ kind: "Committed" });
    expect(await createQueue(secret)).toBe(401);
    expect(await createQueue(main)).toBe(204);
  }, 240_000);

  it("an older Beacon (0.5.0) admits nobody: the approval says so and the account does not gain the device", async () => {
    const laptop = await device("laptop-old", main, true);
    await laptop.rt.dispatch({ kind: "CreateIdentityProfile", ctx: laptop.ctx, operationId: op("create"), label: "Alice" });
    await settle(laptop);
    const { phone, secret, requestId } = await ask(laptop, "phone-old");
    expect(await approve(laptop, requestId, "approve")).toEqual({ kind: "Rejected", reason: "beacon_too_old" });
    await settle(phone, laptop);
    expect((await laptop.rt.query({ kind: "GetDevices", ctx: laptop.ctx })).devices).toHaveLength(1);
    expect((await phone.rt.query({ kind: "GetLinkRequest", ctx: phone.ctx, operationId: op("phone-old-ask") }))?.state).not.toBe("approved");
    expect(await createQueue(secret)).toBe(401);
  }, 120_000);
});
