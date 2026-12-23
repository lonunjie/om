// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { captureGroupLinkFromAddress, getPendingGroupLink, setPendingGroupLink } from "./pendingGroupLink";

describe("a group link opened in this tab", () => {
  it("is taken out of the address and kept for this tab, so it survives first run", () => {
    const token = "B".repeat(40);
    let replaced = "";
    const win = { location: { hash: `#group/${token}`, pathname: "/", search: "" }, history: { replaceState: (_a: unknown, _b: string, url: string) => { replaced = url; } } };
    expect(captureGroupLinkFromAddress(win as unknown as Window)).toBe(true);
    expect(replaced).toBe("/");
    expect(getPendingGroupLink()).toBe(`om:group/${token}`);
    expect(globalThis.sessionStorage.getItem("om.pending-group-link")).toBe(`om:group/${token}`);
    setPendingGroupLink(null);
    expect(globalThis.sessionStorage.getItem("om.pending-group-link")).toBeNull();
  });
});
