// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import type { GroupDetailView, GroupMessageView } from "@om/platform-api";
import { mentionTimes, mentionedChats } from "./mentionMarks";

const detail = { people: [{ account: "me", you: true }, { account: "b", you: false }] } as unknown as GroupDetailView;
const message = (atMs: number, account: string, more: Partial<GroupMessageView> = {}): GroupMessageView =>
  ({ atMs, outgoing: false, text: "hi", senderAccount: "b", mentions: [{ start: 0, end: 2, account }], ...more }) as unknown as GroupMessageView;

describe("mention mark (ADR-0393)", () => {
  it("counts only other people's messages that still mention this person", () => {
    const messages = [message(1, "me"), message(2, "b"), message(3, "me", { outgoing: true }), message(4, "me", { redacted: true }), message(5, "me", { mentions: [] })];
    expect(mentionTimes(detail, messages)).toEqual([1]);
    expect(mentionTimes(null, messages)).toEqual([]);
  });

  it("counts @everyone from someone who may use it (ADR-0396)", () => {
    const people = [{ account: "me", you: true, status: "member" }, { account: "b", you: false, status: "member" }, ...Array.from({ length: 31 }, (_, i) => ({ account: `x${String(i)}`, you: false, status: "member" }))];
    const said = [message(1, "b", { text: "@Everyone lunch?", mentions: [] })];
    expect(mentionTimes({ people: people.slice(0, 3) } as unknown as GroupDetailView, said)).toEqual([1]);
    expect(mentionTimes({ people } as unknown as GroupDetailView, said)).toEqual([]);
    expect(mentionTimes({ people: people.map((p) => (p.account === "b" ? { ...p, admin: true } : p)) } as unknown as GroupDetailView, said)).toEqual([1]);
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
