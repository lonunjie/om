import { toBase64Url } from "@om/home-wire";
import { describe, expect, it } from "vitest";
import { fragmentFromPaste } from "../install/openedLink";
import { testLinkFromFragment } from "./link";
import { onlyBeacon } from "./tester";

const token = "A".repeat(43);
const fragment = `#test/${token}.${toBase64Url(new TextEncoder().encode("https://review.example.test"))}`;

describe("test links (ADR-0461)", () => {
  it("reads the token and the Beacon, and refuses anything else", () => {
    expect(testLinkFromFragment(fragment)).toEqual({ token, beacon: "https://review.example.test" });
    expect(testLinkFromFragment(`#test/${token}`)).toBeNull();
    expect(testLinkFromFragment(`#test/${token}.${toBase64Url(new TextEncoder().encode("http://review.example.test"))}`)).toBeNull();
  });
  it("is found in pasted words", () => {
    expect(fragmentFromPaste(`try this https://app.example.test/${fragment}`)).toBe(fragment);
  });
  it("reaches the review Beacon alone", async () => {
    const asked: string[] = [];
    const only = onlyBeacon("https://review.example.test", (input) => { asked.push(input as string); return Promise.resolve(new Response(null)); });
    await only("https://review.example.test/v1/queues");
    await expect(only("https://other.example.test/v1/introductions")).rejects.toThrow(TypeError);
    expect(asked).toEqual(["https://review.example.test/v1/queues"]);
  });
});
