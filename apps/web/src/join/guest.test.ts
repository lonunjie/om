import { describe, expect, it } from "vitest";
import { encode, map, toBase64Url } from "@om/home-wire";
import { GUEST_BAR_AFTER_MS, GUEST_SEND_WAITS_AFTER_MS, guestStage, inviteBeacon, redeemPass } from "./guest";

const tokenFor = (uri: string): string => toBase64Url(Uint8Array.from([...new Uint8Array(48).fill(7), ...encode([map([[0, uri]])])]));

describe("guest joining (ADR-0354)", () => {
  it("reads the inviter's service out of an invite, and only an https address", () => {
    expect(inviteBeacon(tokenFor("https://om-relay.example.workers.dev"))).toBe("https://om-relay.example.workers.dev");
    expect(inviteBeacon(tokenFor("http://evil.example"))).toBeNull();
    expect(inviteBeacon("not-a-token")).toBeNull();
    expect(inviteBeacon(toBase64Url(new Uint8Array(48)))).toBeNull();
  });

  it("an invite from a full or unreachable service never shows a raw error", async () => {
    const answer = (status: number): typeof fetch => (() => Promise.resolve(new Response(null, { status })));
    expect(await redeemPass("https://b.example", "p", "h", answer(200))).toBe("ok");
    for (const s of [401, 409, 410, 429, 507]) expect(await redeemPass("https://b.example", "p", "h", answer(s))).toBe("full");
    expect(await redeemPass("https://b.example", "p", "h", answer(503))).toBe("unavailable");
    expect(await redeemPass("https://b.example", "p", "h", (() => Promise.reject(new Error("offline"))))).toBe("unavailable");
  });

  it("the bar comes after one hour and sending waits after a day; a finished person sees neither", () => {
    const g = { beacon: "https://b.example", since: 1_000_000, name: "A" };
    expect(guestStage(g, g.since + GUEST_BAR_AFTER_MS - 1)).toBe("none");
    expect(guestStage(g, g.since + GUEST_BAR_AFTER_MS)).toBe("none"); // an hour of use, but nobody has written back yet
    expect(guestStage({ ...g, replyAt: g.since + 5 }, g.since + GUEST_BAR_AFTER_MS - 1)).toBe("none"); // a reply, but not yet an hour
    expect(guestStage({ ...g, replyAt: g.since + 5 }, g.since + GUEST_BAR_AFTER_MS)).toBe("bar");
    expect(guestStage(g, g.since + GUEST_SEND_WAITS_AFTER_MS)).toBe("send_waits");
    expect(guestStage(null, g.since + GUEST_SEND_WAITS_AFTER_MS * 9)).toBe("none");
  });
});

describe("redeemPass against a Beacon that predates guest places", () => {
  it("treats an unknown route (404) as full, so the person goes to normal setup", async () => {
    const f = (() => Promise.resolve(new Response("not found", { status: 404 }))) as unknown as typeof fetch;
    expect(await redeemPass("https://old.example", "A".repeat(32), "ab".repeat(32), f)).toBe("full");
  });
});
