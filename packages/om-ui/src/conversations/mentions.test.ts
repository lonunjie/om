import { describe, expect, it } from "vitest";
import { EVERYONE, MAX_SUGGESTIONS, activeMentionQuery, everyoneRanges, insertMention, matchCandidates, mayMentionEveryone, mentionRanges, textWithMentions } from "./mentions";

describe("mention helpers", () => {
  it("finds the @word under the caret only where a word starts", () => {
    expect(activeMentionQuery("hi @ma", 6)).toEqual({ from: 3, query: "ma" });
    expect(activeMentionQuery("@", 1)).toEqual({ from: 0, query: "" });
    expect(activeMentionQuery("mail me@home", 12)).toBeNull();
    expect(activeMentionQuery("hi @ma there", 12)).toBeNull();
  });
  it("matches names by contains, best prefix first, at most six", () => {
    const all = ["Ann", "Joanna", "Anders", "Bo", "Dan", "Hannah", "Zed", "Anna"].map((name) => ({ id: name, name }));
    expect(matchCandidates(all, "an").map((c) => c.name)).toEqual(["Anders", "Ann", "Anna", "Dan", "Hannah", "Joanna"]);
    expect(matchCandidates(all, "zzz")).toEqual([]);
  });
  it("inserts the label and a space and moves the caret after it", () => {
    expect(insertMention("hi @ma", 3, 6, "Maria")).toEqual({ text: "hi @Maria ", caret: 10, label: "@Maria" });
  });
  it("finds each pick in the sent text in code points, at word boundaries, and drops one that was broken", () => {
    const picks = [{ account: "a".repeat(64), label: "@Zoë" }, { account: "b".repeat(64), label: "@Bo" }];
    expect(mentionRanges("😀 @Zoë and @Bo!", picks)).toEqual([{ start: 2, end: 6, account: "a".repeat(64) }, { start: 11, end: 14, account: "b".repeat(64) }]);
    expect(mentionRanges("@Zoëlle and @Bob", picks)).toEqual([]);
    expect(mentionRanges("hi", picks)).toEqual([]);
  });
  it("builds a rich text with a mention node per range and marks the one naming us", () => {
    const doc = textWithMentions("hi @Bo!", [{ start: 3, end: 6, account: "b".repeat(64), me: true }]);
    expect(doc.blocks[0]).toHaveProperty("children", [{ type: "text", text: "hi " }, { type: "mention", label: "Bo", personId: "b".repeat(64), me: true }, { type: "text", text: "!" }]);
    expect(textWithMentions("plain", [{ start: 9, end: 12 }]).blocks[0]).toHaveProperty("children", [{ type: "text", text: "plain" }]);
  });
});

describe("@everyone (ADR-0396)", () => {
  it("is its own word, any capitals, and never inside a named mention", () => {
    expect(everyoneRanges("@everyone and @Everyone, not a@everyone or @everyones")).toEqual([{ start: 0, end: 9 }, { start: 14, end: 23 }]);
    expect(everyoneRanges("@everyone", [{ start: 0, end: 9 }])).toEqual([]);
  });

  it("is open to all in a small group and to admins in a large one", () => {
    const small = [{ account: "a", status: "member" }, { account: "b", status: "invited" }];
    expect(mayMentionEveryone(small, "a")).toBe(true);
    expect(mayMentionEveryone(small, "b")).toBe(false);
    const large = Array.from({ length: 33 }, (_, i) => ({ account: String(i), status: "member", owner: i === 1 }));
    expect(mayMentionEveryone(large, "0")).toBe(false);
    expect(mayMentionEveryone(large, "1")).toBe(true);
  });

  it("keeps a place after the people", () => {
    const people = Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: `Eve ${String(i)}` }));
    const found = matchCandidates([...people, { id: EVERYONE, name: EVERYONE }], "");
    expect(found).toHaveLength(MAX_SUGGESTIONS);
    expect(found.at(-1)?.id).toBe(EVERYONE);
  });
});
