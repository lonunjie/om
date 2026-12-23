import { describe, expect, it } from "vitest";
import { groupLinkFromFragment, parseGroupLink, webGroupLink } from "./groupLink";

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
