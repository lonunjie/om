// SPDX-License-Identifier: MPL-2.0
// "Connect now" by passing two codes (ADR-0325), with a fake LocalLinkService: the sealing and the channel binding are
// covered by lan-session.test.ts and local-link.test.ts.
import { describe, expect, it, vi } from "vitest";
import type { NearbyLinkStep } from "../../../../../packages/om-ui/src/conversations/nearby";
import { LanSessionError, type SessionPeer } from "../../../../../packages/om-core-wasm/src/lan-session";
import type { LocalLink, LocalLinkBytes, LocalLinkService, OpenLinkOptions } from "./local-link";
import { CODE_PREFIX, createNearbyLinkService, decodeCode, encodeCode } from "./nearby-link";

const OFFER = "a1".repeat(400);
const ANSWER = "b2".repeat(400);
const flush = (): Promise<void> => new Promise((r) => { setTimeout(r, 0); });

function fixture(opts: { allowed?: boolean; fail?: Error } = {}) {
  const closeRest = vi.fn();
  const link = { rest: { close: closeRest } as unknown as LocalLinkBytes, startSession: () => Promise.resolve(null) } as LocalLink;
  const opened: OpenLinkOptions[] = [];
  const localLink = {
    open: async (_id: string, o: OpenLinkOptions) => {
      opened.push(o);
      if (opts.allowed === false) return null;
      if (o.role === "initiate") {
        await o.signaller.send(OFFER);
        if (await o.signaller.receive() !== ANSWER) throw new LanSessionError("refused", "decrypt");
      } else {
        if (await o.signaller.receive() !== OFFER) throw new LanSessionError("refused", "decrypt");
        await o.signaller.send(ANSWER);
      }
      if (opts.fail) throw opts.fail;
      return link;
    },
  } as unknown as LocalLinkService;
  const close = vi.fn();
  const newPeer = (): SessionPeer<LocalLinkBytes> => ({ close } as unknown as SessionPeer<LocalLinkBytes>);
  const onLink = vi.fn();
  const svc = createNearbyLinkService({ localLink, newPeer, onLink, needSession: (id) => id === "bob" });
  return { svc, opened, close, onLink, link, closeRest };
}

function record(a: { onStep(cb: (s: NearbyLinkStep) => void): void }): NearbyLinkStep[] {
  const out: NearbyLinkStep[] = [];
  a.onStep((s) => { out.push(s); });
  return out;
}

describe("codes", () => {
  it("round-trip, are a third shorter than hex, and ignore spaces and line breaks from copying", () => {
    const code = encodeCode(OFFER);
    expect(code.startsWith(CODE_PREFIX)).toBe(true);
    expect(code.length).toBeLessThan(OFFER.length * 0.7);
    expect(decodeCode(code)).toBe(OFFER);
    expect(decodeCode(`  ${code.slice(0, 20)}\n${code.slice(20)} `)).toBe(OFFER);
  });
  it("tell anything else apart", () => {
    for (const t of ["", "hello", "https://example.test/", CODE_PREFIX, `${CODE_PREFIX}a`, `${CODE_PREFIX}ab+c`, OFFER]) expect(decodeCode(t)).toBeNull();
  });
});

describe("connect now", () => {
  it("shows my code first, takes theirs, connects and hands the channel to the host", async () => {
    const f = fixture();
    const a = f.svc.start("alice", "show");
    const steps = record(a);
    await flush();
    expect(steps).toEqual([{ kind: "show", code: encodeCode(OFFER) }]);
    expect(f.opened[0]?.role).toBe("initiate");
    expect(f.opened[0]?.needSession).toBe(false);
    expect(a.give("not a code")).toBe(false);
    expect(a.give(encodeCode(ANSWER))).toBe(true);
    await flush();
    expect(steps.at(-1)).toEqual({ kind: "connected" });
    expect(f.onLink).toHaveBeenCalledWith("alice", f.link);
    expect(a.give(encodeCode(ANSWER))).toBe(false);
  });

  it("scans theirs first, then shows mine, and asks for a session when the host has none", async () => {
    const f = fixture();
    const a = f.svc.start("bob", "scan");
    expect(a.give(encodeCode(OFFER))).toBe(true); // before the service asks for it
    const steps = record(a);
    await flush();
    expect(f.opened[0]?.role).toBe("respond");
    expect(f.opened[0]?.needSession).toBe(true);
    expect(steps).toEqual([{ kind: "show", code: encodeCode(ANSWER) }, { kind: "connected" }]);
  });

  it("says the code is wrong when Core refuses it", async () => {
    const f = fixture();
    const a = f.svc.start("alice", "show");
    const steps = record(a);
    await flush();
    a.give(encodeCode("cc".repeat(10)));
    await flush();
    expect(steps.at(-1)).toEqual({ kind: "failed", reason: "wrong_code" });
    expect(f.onLink).not.toHaveBeenCalled();
  });

  it("says it could not connect when the channel does not open", async () => {
    const f = fixture({ fail: new Error("connection") });
    const a = f.svc.start("alice", "scan");
    const steps = record(a);
    a.give(encodeCode(OFFER));
    await flush();
    expect(steps.at(-1)).toEqual({ kind: "failed", reason: "connection" });
  });

  it("is refused for a contact with the choice off", async () => {
    const f = fixture({ allowed: false });
    const steps = record(f.svc.start("alice", "show"));
    await flush();
    expect(steps).toEqual([{ kind: "failed", reason: "not_allowed" }]);
    expect(f.close).toHaveBeenCalled();
  });

  it("stops on cancel: no step follows and the peer is closed", async () => {
    const f = fixture();
    const a = f.svc.start("alice", "show");
    const steps = record(a);
    await flush();
    a.cancel();
    expect(a.give(encodeCode(ANSWER))).toBe(false);
    await flush();
    expect(steps).toEqual([{ kind: "show", code: encodeCode(OFFER) }]);
    expect(f.close).toHaveBeenCalled();
    expect(f.onLink).not.toHaveBeenCalled();
  });
});
