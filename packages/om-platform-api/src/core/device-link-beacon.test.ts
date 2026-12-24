import { describe, expect, it } from "vitest";
import { deviceLinkBeacon } from "./devices";

/** version, expiry, one-time secret, two capabilities with their lengths, address: the layout Core writes (`encode_link`). */
function link(address: string, version = 2, caps: readonly number[] = [32, 32]): string {
  const bytes = [version, 0, 0, 0, 1, ...new Array<number>(16).fill(9), ...caps.flatMap((n) => [n, ...new Array<number>(n).fill(5)]), ...new TextEncoder().encode(address)];
  return `om:link/${btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}

describe("the Beacon a device link names (ADR-0377)", () => {
  it("is read from a link of this version", () => {
    expect(deviceLinkBeacon(link("https://om-relay.me.workers.dev/"))).toBe("https://om-relay.me.workers.dev/");
    expect(deviceLinkBeacon(` ${link("https://b.example/")} `)).toBe("https://b.example/");
  });
  it("is absent from an older, cut short or malformed link", () => {
    expect(deviceLinkBeacon(link("https://b.example/", 1))).toBeUndefined();
    expect(deviceLinkBeacon(link(""))).toBeUndefined();
    expect(deviceLinkBeacon(`om:link/${"A".repeat(22)}`)).toBeUndefined();
    expect(deviceLinkBeacon("https://b.example/#invite/AAAA")).toBeUndefined();
  });
});
