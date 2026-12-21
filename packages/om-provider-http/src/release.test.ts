// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { HomeError, RELEASE_PATH, encodeHomeError } from "@om/home-wire";
import { readRelease } from "./release";

const BASE = "https://b.example";
const http = (reply: () => Response, seen: Request[] = []) => ({ timeoutMs: 1000, admission: new Uint8Array(32).fill(7), fetch: (i: RequestInfo | URL, init?: RequestInit) => { seen.push(new Request(i, init)); return Promise.resolve(reply()); } });
const homeError = (name: "not_found" | "unauthorized", status: number) => () => new Response(encodeHomeError(new HomeError(name)) as BodyInit, { status, headers: { "content-type": "application/cbor" } });

describe("readRelease", () => {
  it("asks with the setup secret in a header, never in the URL", async () => {
    const seen: Request[] = [];
    expect(await readRelease(BASE, http(() => new Response('{"version":"0.5.0"}'), seen))).toEqual({ kind: "ok", version: "0.5.0" });
    expect(seen[0]?.url).toBe(BASE + RELEASE_PATH);
    expect(seen[0]?.headers.get("om-admission")).not.toBeNull();
  });

  it("a Beacon from before this read is silent; no answer or a gateway page is unreachable; a refusal or nonsense is failed", async () => {
    expect(await readRelease(BASE, http(homeError("not_found", 404)))).toEqual({ kind: "silent" });
    for (const reply of [homeError("unauthorized", 401), () => new Response("{}"), () => new Response("not json")]) expect((await readRelease(BASE, http(reply))).kind).toBe("failed");
    expect((await readRelease(BASE, http(() => new Response("<html>", { status: 500 })))).kind).toBe("unreachable");
    expect((await readRelease(BASE, { ...http(() => new Response()), fetch: () => Promise.reject(new Error("down")) })).kind).toBe("unreachable");
    expect((await readRelease(BASE, { timeoutMs: 1000, fetch: () => Promise.reject(new Error("never")) })).kind).toBe("failed"); // no secret on this device: not asked
  });
});
