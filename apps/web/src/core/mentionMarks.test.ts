// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import type { GroupDetailView, GroupMessageView } from "@om/platform-api";
import { mentionTimes, mentionedChats } from "./mentionMarks";

const detail = { people: [{ account: "me", you: true }, { account: "b", you: false }] } as unknown as GroupDetailView;
const message = (atMs: number, account: string, more: Partial<GroupMessageView> = {}): GroupMessageView =>
  ({ atMs, outgoing: false, mentions: [{ start: 0, end: 2, account }], ...more }) as unknown as GroupMessageView;

describe("mention mark (ADR-0393)", () => {
  it("counts only other people's messages that still mention this person", () => {
    const messages = [message(1, "me"), message(2, "b"), message(3, "me", { outgoing: true }), message(4, "me", { redacted: true }), message(5, "me", { mentions: [] })];
    expect(mentionTimes(detail, messages)).toEqual([1]);
    expect(mentionTimes(null, messages)).toEqual([]);
  });

  it("marks a chat until the mention has been seen", () => {
    const times = new Map([["g", [10]]]);
    expect([...mentionedChats(times, new Map([["g", 9]]), null)]).toEqual(["g"]);
    expect(mentionedChats(times, new Map([["g", 10]]), null).size).toBe(0);
    expect(mentionedChats(times, new Map([["g", 9]]), "g").size).toBe(0);
    expect(mentionedChats(times, new Map(), null).size).toBe(0);
    expect(mentionedChats(times, null, null).size).toBe(0);
  });
});
