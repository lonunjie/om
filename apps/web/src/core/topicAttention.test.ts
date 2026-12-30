import { describe, expect, it } from "vitest";
import { followedThroughMute, heardTimes, readAttention } from "./topicAttention";

describe("group topics followed and muted", () => {
  const attention = readAttention(new Set(["g\nt1\nfollow", "g\nt2\nmute", "g\nt3\nloud", "broken"]));

  it("reads what was stored and leaves out the rest", () => {
    expect([...attention.keys()]).toEqual(["g"]);
    expect([...(attention.get("g") ?? [])]).toEqual([["t1", "follow"], ["t2", "mute"]]);
  });

  it("counts a muted topic only where it names you, and tells followed messages apart", () => {
    const in_ = (atMs: number, topicId?: string, outgoing = false) => ({ atMs, outgoing, ...(topicId === undefined ? {} : { topicId }) });
    const messages = [in_(1), in_(2, "t1"), in_(3, "t2"), in_(4, "t2"), in_(5, "t1", true)];
    expect(heardTimes(messages, attention.get("g"), [4])).toEqual({ counted: [1, 2, 4], followed: [2] });
    expect(heardTimes(messages, undefined, [])).toEqual({ counted: [1, 2, 3, 4], followed: [] });
  });
});

describe("a followed topic in a muted group", () => {
  const digests = new Map([["g", { incomingAt: [1, 2, 3] }], ["h", { incomingAt: [4] }]]);

  it("is heard for that topic alone", () => {
    const out = followedThroughMute(digests, new Set(["g", "h"]), new Map([["g", [2]]]), new Set(["g", "h"]));
    expect(out.digests.get("g")?.incomingAt).toEqual([2]);
    expect([...(out.quiet ?? [])]).toEqual(["h"]);
  });

  it("changes nothing where the group is not muted by hand", () => {
    const quiet = new Set(["g"]);
    const out = followedThroughMute(digests, quiet, new Map([["g", [2]]]), new Set<string>());
    expect(out.quiet).toBe(quiet);
    expect(out.digests).toBe(digests);
  });
});

describe("a followed or muted reply thread", () => {
  it("wins over the topic's choice", () => {
    const replies = [
      { outgoing: false, atMs: 1, topicId: "t", threadRootId: "r1" },
      { outgoing: false, atMs: 2, threadRootId: "r2" },
    ];
    const asked = new Map([["t", "mute" as const], ["r1", "follow" as const], ["r2", "mute" as const]]);
    expect(heardTimes(replies, asked, [])).toEqual({ counted: [1], followed: [1] });
  });
});
