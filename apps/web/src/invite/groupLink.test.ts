import { describe, expect, it } from "vitest";
import { groupLinkFromFragment, groupPassesFromFragment, parseGroupLink, webGroupLink } from "./groupLink";

const token = "A1-_".repeat(40);
const link = `om:group/${token}`;

describe("group link grammar", () => {
  it("finds the link in either form, and nothing else", () => {
    expect(parseGroupLink(` ${link} `)).toBe(link);
    expect(parseGroupLink(`join us https://om.test/#group/${token}`)).toBe(link);
    expect(parseGroupLink(`om:invite/${token}`)).toBeNull();
    expect(parseGroupLink("om:group/short")).toBeNull();
    expect(parseGroupLink(`om:group/${"a".repeat(2601)}`)).toBeNull();
  });

  it("puts the token after the # for sharing and reads it back from the address", () => {
    expect(webGroupLink(link, "https://om.test/")).toBe(`https://om.test/#group/${token}`);
    expect(webGroupLink("not a link", "https://om.test")).toBe("not a link");
    expect(groupLinkFromFragment(`#group/${token}`)).toBe(link);
    expect(groupLinkFromFragment(`#invite/${token}`)).toBeNull();
  });
});

describe("guest places on a group link (ADR-0451)", () => {
  const pass = "p".repeat(32);

  it("travel after the token and are read back; anything else is ignored", () => {
    const shared = webGroupLink(link, "https://om.test", [pass, "bad", pass]);
    expect(shared).toBe(`https://om.test/#group/${token}~${pass}.${pass}`);
    const fragment = shared.slice(shared.indexOf("#"));
    expect(groupLinkFromFragment(fragment)).toBe(link);
    expect(groupPassesFromFragment(fragment)).toEqual([pass, pass]);
    expect(groupPassesFromFragment(`#group/${token}`)).toEqual([]);
    expect(groupLinkFromFragment(`#group/${token}~short`)).toBeNull();
    expect(parseGroupLink(shared)).toBe(link);
  });
});
