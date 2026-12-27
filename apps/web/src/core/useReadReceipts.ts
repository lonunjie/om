import { useEffect, useRef } from "react";
import type { ConversationId } from "@om/platform-api";
import type { ConversationServices } from "@om/ui";

/**
 * Tells Core that the open chat is in front of the person, so it can send read receipts where they are on (ADR-0388) and tell
 * this account's other devices how far it was read (ADR-0409). `incomingAt` is when each message of theirs in the open chat or
 * group came. A chat that is open in a hidden window has not been read; it counts when the window shows again.
 */
export function useReadReceipts(s: ConversationServices, open: ConversationId | null, incomingAt: readonly number[] | undefined): void {
  const told = useRef("");
  const count = incomingAt?.length ?? 0;
  const last = incomingAt?.[count - 1] ?? 0;
  useEffect(() => {
    if (open === null || count === 0) return undefined;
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
  }, [s, open, count, last]);
}
