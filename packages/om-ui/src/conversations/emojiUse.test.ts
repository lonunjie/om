// Which emoji are offered as the person's own (ADR-UIUX-0025).
import { describe, expect, it } from "vitest";
import { EMOJI_GROUPS } from "./emojiList";
import { emojiOnly, firstEmoji, MAX_EMOJI_HISTORY, ownEmoji, readEmojiHistory, recordEmoji, type EmojiHistory } from "./emojiUse";

const DAY = 86_400_000;
const use = (...taps: readonly (readonly [string, number])[]): EmojiHistory => taps.reduce<EmojiHistory>((h, [k, at]) => recordEmoji(h, k, at), []);

describe("the person's own emoji", () => {
  it("puts the one used last first, then the most used, and leaves out the common ones", () => {
    const h = use(["a", 0], ["a", 1], ["b", 2], ["c", 3], ["c", 4], ["c", 5], ["d", 6]);
    expect(ownEmoji(h, 4, 7, [])).toEqual(["d", "c", "a", "b"]);
    expect(ownEmoji(h, 2, 7, ["d"])).toEqual(["c", "a"]);
    expect(ownEmoji([], 4, 7, [])).toEqual([]);
  });

  it("lets old use fade", () => {
    const h = use(["old", 0], ["old", 1], ["old", 2], ["new", 60 * DAY], ["new", 60 * DAY + 1], ["last", 60 * DAY + 2]);
    expect(ownEmoji(h, 3, 60 * DAY + 3, [])).toEqual(["last", "new", "old"]);
  });

  it("is kept short, and a stored one that is not as written is dropped", () => {
    let h: EmojiHistory = [];
    for (let i = 0; i < MAX_EMOJI_HISTORY + 20; i++) h = recordEmoji(h, `k${String(i)}`, i);
    expect(h).toHaveLength(MAX_EMOJI_HISTORY);
    expect(h[0]?.k).toBe(`k${String(MAX_EMOJI_HISTORY + 19)}`);
    expect(readEmojiHistory(JSON.parse(JSON.stringify(h)))).toEqual(h);
    expect(readEmojiHistory([{ k: "", s: 1, at: 1 }, { k: "a", s: -1, at: 1 }, { k: "b", s: 1, at: 1.5 }, { k: "c", s: 1, at: 1 }, { k: "c", s: 2, at: 2 }, 5, null])).toEqual([{ k: "c", s: 1, at: 1 }]);
    expect(readEmojiHistory({})).toEqual([]);
  });

  it("takes one whole emoji from what was typed", () => {
    expect(firstEmoji("ab")).toBeNull();
    expect(firstEmoji("12")).toBeNull();
    expect(firstEmoji("ok \u{1F1F5}\u{1F1ED} then")).toBe("\u{1F1F5}\u{1F1ED}");
    expect(firstEmoji("\u{1F44D}\u{1F3FD}\u{1F602}")).toBe("\u{1F44D}\u{1F3FD}");
  });

  it("lists each emoji once in its kind", () => {
    for (const group of EMOJI_GROUPS) {
      expect(new Set(group).size).toBe(group.length);
      for (const k of group) expect(firstEmoji(k)).toBe(k);
    }
  });
});

describe("a message that is only emoji", () => {
  it("is one to three emoji and nothing else", () => {
    for (const yes of ["👍", " ❤️ ", "🎉🎉🎉", "👨‍👩‍👧", "🇯🇵", "1️⃣", "👋🏽 🙂"]) expect(emojiOnly(yes), yes).toBe(true);
    for (const no of ["", "hi", "ok 👍", "🎉🎉🎉🎉", "©", "1", "✓"]) expect(emojiOnly(no), no).toBe(false);
  });
});
