import { useEffect, useRef, useState } from "react";
import type { ConversationId } from "@om/platform-api";
import type { ConversationServices } from "@om/ui";

/**
 * Tells Core that the open chat is in front of the person (ADR-0388), so it can send read receipts. Only while they are on: with
 * them off nothing is written, not even here. `incomingAt` is when each message in the open one-to-one chat came; a Room has none.
 * A chat that is open in a hidden window has not been read; it counts when the window shows again.
 */
export function useReadReceipts(s: ConversationServices, open: ConversationId | null, incomingAt: readonly number[] | undefined): void {
  const [on, setOn] = useState(false);
  const told = useRef("");
  useEffect(() => {
    let live = true;
    const q = { kind: "GetReadReceipts", ctx: s.ctx } as const;
    const refresh = (): void => { s.client.query(q).then((v) => { if (live) setOn(v.on); }, () => undefined); };
    refresh();
    let stop: (() => void) | null = null;
    try { stop = s.client.subscribe(q, refresh); } catch { /* it stays as it was last read */ }
    return () => { live = false; stop?.(); };
  }, [s.client, s.ctx]);
  const count = incomingAt?.length ?? 0;
  const last = incomingAt?.[count - 1] ?? 0;
  useEffect(() => {
    if (!on || open === null || count === 0) return undefined;
    const key = `${open} ${String(count)} ${String(last)}`;
    const tell = (): void => {
      if (document.visibilityState === "hidden" || told.current === key) return;
      const r = s.registry.resolve({ actionId: "mark-conversation-seen", params: { conversationId: open }, ctx: s.ctx, origin: "direct" });
      if (r.status !== "intent") return;
      told.current = key;
      s.client.dispatch(r.intent).catch(() => { if (told.current === key) told.current = ""; });
    };
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => { document.removeEventListener("visibilitychange", tell); };
  }, [s, on, open, count, last]);
}
