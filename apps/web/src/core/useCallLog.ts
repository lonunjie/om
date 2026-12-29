// Keeps this device's call history (ADR-0432) from what Core shows: the current one-to-one call, its missed-call notices and
// the group call this device joined. Sealed with the identity's other private state; never sent.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CallNotice, CallView, ConversationId } from "@om/platform-api";
import { clearCalls, clearChatCalls, EMPTY_CALL_LOG, noteCall, noteGroupJoined, noteGroupLeft, noteMissed, type CallLog } from "@om/ui";

export interface CallLogSync {
  readonly loadCallLog?: (() => Promise<CallLog>) | undefined;
  readonly saveCallLog?: ((log: CallLog) => void) | undefined;
}

type Change = (log: CallLog) => CallLog;

export function useCallLog(sync: CallLogSync | undefined) {
  const load = sync?.loadCallLog;
  const save = sync?.saveCallLog;
  const [log, setLog] = useState<CallLog>(EMPTY_CALL_LOG);
  const current = useRef<CallLog>(EMPTY_CALL_LOG);
  // Changes made before the stored history is read wait here, so that reading it never drops them.
  const waiting = useRef<Change[] | null>(load === undefined ? null : []);
  const store = useRef(save);
  store.current = save;
  const change = useCallback((next: Change): void => {
    if (waiting.current !== null) { waiting.current.push(next); return; }
    const after = next(current.current);
    if (after === current.current) return;
    current.current = after;
    setLog(after);
    store.current?.(after);
  }, []);
  const loadRef = useRef(load);
  loadRef.current = load;
  const stored = load !== undefined;
  useEffect(() => {
    if (!stored) return;
    let live = true;
    waiting.current ??= [];
    loadRef.current?.().then((saved) => {
      if (!live) return;
      const held = waiting.current ?? [];
      waiting.current = null;
      current.current = saved;
      setLog(saved);
      for (const next of held) change(next);
    }, () => undefined);
    return () => { live = false; };
  }, [stored, change]);

  /** Calls this app run saw before they were over: only for those is "now" the time they ended. */
  const watched = useRef(new Set<string>());
  const view = useCallback((next: CallView): void => {
    const now = Date.now();
    if (next.state !== "ended" && next.state !== "failed") watched.current.add(next.callSessionId);
    const seen = watched.current.has(next.callSessionId);
    change((l) => noteCall(l, next, now, seen));
  }, [change]);
  const missed = useCallback((notices: readonly CallNotice[]): void => { change((l) => noteMissed(l, notices)); }, [change]);
  const groupJoined = useCallback((callId: string, group: ConversationId, video: boolean): void => {
    const now = Date.now();
    change((l) => noteGroupJoined(l, callId, group, video, now));
  }, [change]);
  const groupLeft = useCallback((callId: string): void => {
    const now = Date.now();
    change((l) => noteGroupLeft(l, callId, now));
  }, [change]);
  const clear = useCallback((): void => { const now = Date.now(); change((l) => clearCalls(l, now)); }, [change]);
  const clearChat = useCallback((chat: ConversationId): void => { const now = Date.now(); change((l) => clearChatCalls(l, chat, now)); }, [change]);
  return { log, view, missed, groupJoined, groupLeft, clear, clearChat };
}
