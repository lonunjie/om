// SPDX-License-Identifier: MPL-2.0
// Runs the typed client against the real engineering module when it has been built (`pnpm --filter @om/core-wasm build:wasm:scope`);
// the module is not part of any release, so the suite skips when the file is absent.
import { existsSync, readFileSync } from "node:fs";
import { asOperationId, type ConfirmationToken, type ProfileExecutionContext } from "@om/platform-api";
import { describe, expect, it } from "vitest";
import { instantiateCore } from "./wasm";
import { createScopeEngines } from "./scope-engines";
import { connectPair } from "./test-support-lan-signal";
import { fromHex } from "./types";

const wasm = new URL("../dist/om_wasm_scope.wasm", import.meta.url);
const hex = (b: string, n: number) => b.repeat(n);

const room = JSON.stringify(["profile", hex("99", 32)]);
const head = { serviceId: hex("61", 32), version: 1, hash: hex("01", 32), endpoints: [{ id: hex("10", 16), state: 1 }] };
const bridgeOffer = {
  head, mapping: { incarnation: hex("05", 16), namespace: "test.net", foreignScope: "external group", direction: 3 as const, allowedClasses: [1, 2] },
  approvers: [{ kind: 1, id: hex("01", 32) }], name: "Relay", externalClaim: null,
};

describe.skipIf(!existsSync(wasm))("scope-engines typed client", () => {
  it("refuses unscoped handles, offers, and caller-supplied Room authority", async () => {
    const core = await instantiateCore(readFileSync(wasm));
    const engines = createScopeEngines(core);
    const { bridgeRoom, roomServices } = engines;
    const denied = { refused: "not_authorized" };
    expect(bridgeRoom.open(room, { quorum: 1, sequencingTimeout: 300, freshnessBound: 600 })).toEqual(denied);
    expect(bridgeRoom.propose(room, bridgeOffer)).toEqual(denied);
    expect(bridgeRoom.admit(room, ["room.add_bridge"], { ...bridgeOffer, now: 0 })).toEqual(denied);
    expect(roomServices.open(room, { quorum: null, sequencingTimeout: 300 })).toEqual(denied);
    expect(roomServices.install(room, ["room.install_service"], {
      head, incarnation: hex("05", 16), filterClasses: null, approvers: [],
    })).toEqual(denied);
    expect(engines.spaceBinding.propose("s")).toEqual(denied);
    expect(engines.lanTransfer.openReceiver("t", 10)).toEqual(denied);
  });

  it("isolates scoped handles and removes them on profile close", async () => {
    const core = await instantiateCore(readFileSync(wasm));
    core.call({ cmd: "init", home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] } });
    const open = (profileId: string) => core.call({ cmd: "open_profile", profileId, records: [] }) as ProfileExecutionContext;
    const ctx = open("profile");
    const a = createScopeEngines(core, ctx);
    const b = createScopeEngines(core, open("other"));
    expect(a.spaceBinding.propose("s")).toEqual({ done: true });
    expect(a.spaceBinding.childAccepts("s")).toEqual({ refused: "unverified_child_state" });
    expect(a.spaceBinding.view("s")).toEqual({ official: false, spaceSide: true, childSide: false, bound: false });
    expect(a.lanTransfer.openReceiver("t", 10)).toEqual({ done: true });
    expect(a.lanTransfer.accept("t", 5, 5)).toEqual({ refused: "bad_chunk" });
    expect(b.spaceBinding.view("s")).toEqual({ refused: "unknown_handle" });
    expect(b.lanTransfer.receiverView("t")).toEqual({ refused: "unknown_handle" });

    const offer = { head, incarnation: hex("05", 16), capabilities: [], filterClasses: null, approvers: [], name: "Assistant" };
    expect(a.roomServices.propose(room, offer)).toEqual({ refused: "not_authorized" });
    expect(a.bridgeRoom.propose(room, bridgeOffer)).toEqual({ refused: "not_authorized" });
    expect(b.roomServices.list(room)).toEqual({ refused: "not_authorized" });
    expect(b.bridgeRoom.list(room)).toEqual({ refused: "not_authorized" });

    core.call({ cmd: "close_profile", profileId: ctx.profileId });
    const reopened = createScopeEngines(core, open("profile"));
    expect(() => a.spaceBinding.view("s")).toThrow();
    expect(reopened.spaceBinding.view("s")).toEqual({ refused: "unknown_handle" });
    expect(reopened.lanTransfer.receiverView("t")).toEqual({ refused: "unknown_handle" });
  });

  it("issues to an active relationship, seals one reply the requester verifies, denies replay, and retires the issued slots", async () => {
    const { alice, bob, aConv, bConv } = await connectPair();
    const { core, ctx, rt } = alice;
    const responder = alice.engines.lanAsyncKey;
    const expiresAt = Math.floor(Date.now() / 1000) + 600;
    const device = (await rt.query({ kind: "GetDevices", ctx })).devices.find((d) => d.isCurrent);
    const [conversation] = await rt.query({ kind: "GetConversationList", ctx });
    if (!device || !conversation) throw new Error("expected a local device and active conversation");

    const issue = () => responder.issue(ctx, aConv, expiresAt);
    expect(responder.issue(ctx, "unknown", expiresAt)).toEqual({ refused: "unavailable" });
    const issued = issue();
    if ("refused" in issued) throw new Error(issued.refused);
    expect(issued.capability).toMatch(/^[0-9a-f]{64}$/);
    const requestId = hex("03", 16);
    const encode = (frame: Record<string, unknown>) => {
      const encoded = core.call({ cmd: "lan_frame_encode", frame }) as { frame?: string };
      if (encoded.frame === undefined) throw new Error("expected a canonical LAN frame");
      return encoded.frame;
    };
    // Bob asks with the capability Alice issued; only Bob's own request is accepted as a reply (ADR-0312).
    const requester = bob.engines.lanAsyncKey;
    expect(requester.request(bob.ctx, "unknown", issued.capability)).toEqual({ refused: "unavailable" });
    const asked = requester.request(bob.ctx, bConv, issued.capability);
    if ("refused" in asked) throw new Error(asked.refused);
    const frameIn = fromHex(asked.frame);
    expect(frameIn).toEqual(fromHex(encode({
      kind: "fetch_async_key", requestId: asked.requestId, deviceId: device.id, profile: 1, capability: issued.capability,
    })));
    const reply = responder.handleFrame(ctx, aConv, frameIn);
    if (!("kind" in reply) || reply.kind !== "bundle") throw new Error(JSON.stringify(reply));
    expect(reply.requestId).toBe(asked.requestId);
    // Sealed in a delivery bucket, never the bundle in the clear.
    expect([1024, 4096, 16384, 65536, 131072].some((b) => reply.sealedBundle.length / 2 > b)).toBe(true);
    const tampered = reply.sealedBundle.slice(0, -2) + (reply.sealedBundle.endsWith("00") ? "01" : "00");
    const second = requester.request(bob.ctx, bConv, issued.capability);
    if ("refused" in second) throw new Error(second.refused);
    expect(requester.open(bob.ctx, bConv, second.requestId, tampered)).toEqual({ refused: "unavailable" });
    expect(requester.open(bob.ctx, bConv, second.requestId, reply.sealedBundle)).toEqual({ refused: "unavailable" });
    // Alice cannot open what was sealed to Bob, and a stranger's request id is refused.
    expect(alice.engines.lanAsyncKey.open(ctx, aConv, asked.requestId, reply.sealedBundle)).toEqual({ refused: "unavailable" });
    const opened = requester.open(bob.ctx, bConv, asked.requestId, reply.sealedBundle);
    if ("refused" in opened) throw new Error(opened.refused);
    expect(opened.bundle).toMatch(/^[0-9a-f]+$/);
    expect(requester.open(bob.ctx, bConv, asked.requestId, reply.sealedBundle)).toEqual({ refused: "unavailable" });

    const request = fromHex(encode({ kind: "fetch_async_key", requestId, deviceId: device.id, profile: 1, capability: issued.capability }));
    const denied = { kind: "error", frame: encode({ kind: "error", id: requestId, code: 1 }) };
    const deniedIn = { kind: "error", frame: encode({ kind: "error", id: asked.requestId, code: 1 }) };
    expect(responder.handleFrame(ctx, aConv, frameIn)).toEqual(deniedIn);
    expect(responder.handleFrame(ctx, aConv, request)).toEqual(denied);
    expect(responder.handleFrame(ctx, "unknown", request)).toEqual(denied);
    expect(responder.handleFrame(ctx, aConv, fromHex(denied.frame))).toEqual({ kind: "ignored" });

    for (let i = 1; i < 64; i++) expect(issue()).toHaveProperty("capability");
    expect(issue()).toEqual({ refused: "unavailable" });
    expect(responder.retire(ctx, aConv)).toEqual({ done: true });
    expect(responder.handleFrame(ctx, aConv, request)).toEqual(denied);
    for (let i = 0; i < 64; i++) expect(issue()).toHaveProperty("capability");

    const confirmId = asOperationId("confirm-lan-block");
    await rt.dispatch({ kind: "IssueConfirmation", ctx, operationId: confirmId, intentKind: "BlockPerson", target: conversation.personId });
    const confirmed = await rt.query({ kind: "GetConfirmation", ctx, operationId: confirmId });
    if (!confirmed) throw new Error("expected a block confirmation");
    const blockId = asOperationId("block-lan-peer");
    await rt.dispatch({
      kind: "BlockPerson", ctx, operationId: blockId, personId: conversation.personId, scope: "local",
      confirmation: { nonce: confirmed.nonce } as ConfirmationToken,
    });
    expect((await rt.pendingOperations(ctx)).find((op) => op.operationId === blockId)?.outcome).toEqual({ kind: "Committed" });
    expect(responder.handleFrame(ctx, aConv, request)).toEqual(denied);
    expect(issue()).toEqual({ refused: "unavailable" });
  });
});
