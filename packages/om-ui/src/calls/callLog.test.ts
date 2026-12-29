// This device's call history (ADR-0432).
import { describe, expect, it } from "vitest";
import { asConversationId, type CallNotice, type CallView } from "@om/platform-api";
import { callDuration, callsInChat, clearCalls, clearChatCalls, EMPTY_CALL_LOG, MAX_CALL_LOG, noteCall, noteGroupJoined, noteGroupLeft, noteMissed, outcomeOf, readCallLog, type CallEntry, type CallLog } from "./callLog";

const BO = asConversationId("conv-bo");
const view = (patch: Partial<CallView>): CallView => ({
  callSessionId: "c1", conversationId: BO, media: "audio", state: "ringing", outgoing: true, ringDeadlineMs: null, reason: null,
  localMediaFlags: 0, peerMediaFlags: 0, route: null, deliveryUnsure: false, restartAttempt: 0, wakeAtMs: null, ...patch,
});
const notice = (patch: Partial<CallNotice>): CallNotice => ({ callSessionId: "m1", conversationId: BO, reason: "timeout", atMs: 500, folded: false, ...patch });

describe("call history", () => {
  it("keeps an answered call with how long it lasted", () => {
    let log = noteCall(EMPTY_CALL_LOG, view({}), 1000, true);
    log = noteCall(log, view({ state: "active" }), 2000, true);
    log = noteCall(log, view({ state: "active", route: "direct" }), 3000, true);
    log = noteCall(log, view({ state: "ended", reason: "hangup" }), 62_000, true);
    expect(log.entries).toHaveLength(1);
    const [entry] = log.entries;
    expect(entry).toMatchObject({ outgoing: true, video: false, at: 1000, answeredAt: 2000, endedAt: 62_000 });
    expect(outcomeOf(entry as CallEntry)).toBe("outgoing");
    expect(callDuration(entry as CallEntry)).toBe("1:00");
    // Core keeps showing the ended call: nothing changes, and nothing is written again.
    expect(noteCall(log, view({ state: "ended", reason: "hangup" }), 90_000, true)).toBe(log);
  });

  it("says how an unanswered call went", () => {
    const after = (patch: Partial<CallView>) => outcomeOf(noteCall(noteCall(EMPTY_CALL_LOG, view({ outgoing: patch.outgoing ?? true }), 1, true), view({ ...patch, state: "ended" }), 2, true).entries[0] as CallEntry);
    expect(after({ reason: "timeout" })).toBe("noAnswer");
    expect(after({ reason: "canceled" })).toBe("canceled");
    expect(after({ reason: "declined" })).toBe("declined");
    expect(after({ reason: "busy" })).toBe("busy");
    expect(after({ outgoing: false, reason: "canceled" })).toBe("missed");
    expect(after({ outgoing: false, reason: "declined" })).toBe("declined");
    expect(after({ outgoing: false, reason: "answered_elsewhere" })).toBe("elsewhere");
    expect(after({ reason: "failed" })).toBe("failed");
  });

  it("does not guess when a call first seen already over happened, and takes no end time it did not see", () => {
    expect(noteCall(EMPTY_CALL_LOG, view({ state: "ended", reason: "hangup" }), 5, false)).toBe(EMPTY_CALL_LOG);
    const open = noteCall(EMPTY_CALL_LOG, view({ state: "active" }), 1, true);
    const later = noteCall(open, view({ state: "ended", reason: "hangup" }), 999_999, false);
    expect(later.entries[0]?.endedAt).toBeUndefined();
  });

  it("takes in missed calls once, and not again after the history is cleared", () => {
    const log = noteMissed(EMPTY_CALL_LOG, [notice({}), notice({ callSessionId: "m2", atMs: 900, folded: true })]);
    expect(log.entries.map((e) => [e.id, outcomeOf(e), e.several])).toEqual([["m2", "missed", true], ["m1", "missed", undefined]]);
    expect(noteMissed(log, [notice({})])).toBe(log);
    const cleared = clearCalls(log, 1000);
    expect(noteMissed(cleared, [notice({})])).toBe(cleared);
    expect(noteMissed(cleared, [notice({ callSessionId: "m3", atMs: 1001 })]).entries).toHaveLength(1);
  });

  it("clears a chat's calls from the chat and keeps them in the history", () => {
    const log = noteMissed(EMPTY_CALL_LOG, [notice({})]);
    const cleared = clearChatCalls(log, BO, 600);
    expect(callsInChat(cleared, BO)).toEqual([]);
    expect(cleared.entries).toHaveLength(1);
  });

  it("keeps a group call joined again as one row, apart from the one-to-one chat", () => {
    let log = noteGroupJoined(EMPTY_CALL_LOG, "g1", BO, true, 10);
    log = noteGroupLeft(log, "g1", 20);
    log = noteGroupJoined(log, "g1", BO, true, 30);
    expect(log.entries).toEqual([{ id: "g1", conversationId: BO, video: true, outgoing: false, group: true, at: 10, answeredAt: 10 }]);
    expect(callsInChat(log, BO)).toEqual([]);
  });

  it("stays bounded, newest first, and drops what is malformed when read back", () => {
    let log: CallLog = EMPTY_CALL_LOG;
    log = noteMissed(log, Array.from({ length: MAX_CALL_LOG + 5 }, (_, i) => notice({ callSessionId: `n${String(i)}`, atMs: i + 1 })));
    expect(log.entries).toHaveLength(MAX_CALL_LOG);
    expect(log.entries[0]?.id).toBe(`n${String(MAX_CALL_LOG + 4)}`);
    // An evicted old notice is not taken in again.
    expect(noteMissed(log, [notice({ callSessionId: "n0", atMs: 1 })])).toBe(log);
    expect(readCallLog(JSON.parse(JSON.stringify(log)))).toEqual(log);
    expect(readCallLog({ entries: [{ id: 1 }, null], clearedAt: "x", clearedChats: { a: -1 } })).toEqual(EMPTY_CALL_LOG);
    expect(readCallLog("no")).toBe(EMPTY_CALL_LOG);
  });
});
