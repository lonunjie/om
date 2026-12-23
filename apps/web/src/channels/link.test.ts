import { describe, expect, it } from "vitest";
import { channelLinkFromFragment, parseChannelLink, webChannelLink } from "./link";

const at = { id: "ab".repeat(32), pin: "cd".repeat(32), beacon: "https://beacon.example" };

describe("channel links", () => {
  it("round-trips with everything in the fragment", () => {
    const link = webChannelLink(at, "https://om.example/");
    expect(link.startsWith("https://om.example/#channel/")).toBe(true);
    expect(new URL(link).pathname).toBe("/");
    expect(parseChannelLink(`see ${link}`)).toEqual(at);
    const canonical = channelLinkFromFragment(new URL(link).hash);
    expect(parseChannelLink(canonical ?? "")).toEqual(at);
  });

  it("refuses what is not a channel link, and a Beacon address that is not https", () => {
    for (const s of ["", "om:invite/abcdefghijklmnop", "https://om.example/#channel/abc", "x".repeat(3000)]) expect(parseChannelLink(s)).toBeNull();
    const plain = webChannelLink({ ...at, beacon: "http://localhost:8788" }, "https://om.example");
    expect(parseChannelLink(plain)).toBeNull();
    expect(parseChannelLink(plain, { allowLoopbackHttp: true })?.beacon).toBe("http://localhost:8788");
    expect(channelLinkFromFragment("#invite/abc")).toBeNull();
  });
});
