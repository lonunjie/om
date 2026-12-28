// SPDX-License-Identifier: MPL-2.0
/**
 * Keeps the live locations this device started moving while OM is on screen, ends them at their time, and says on screen
 * that the place is being shared, with Stop (ADR-0405). Nothing is read unless a share is running.
 */
import { useEffect, useRef, useState } from "react";
import type { ConversationId, ConversationSummary, MessageId } from "@om/platform-api";
import { Button, Icon, resolveIntent, firstOutcome, shownName, stopLive, useNow, type ComposerCapture, type ConversationServices, type LiveCopy } from "@om/ui";

/** How often the place is read, how far it must have moved to be sent, and how long an unmoved place goes before it is sent again. */
export const LIVE_EVERY_MS = 60_000;
export const LIVE_MOVE_M = 30;
export const LIVE_BEAT_MS = 5 * 60_000;
const FIRST_MS = 5_000;

interface Sent { readonly latE7: number; readonly lonE7: number; readonly at: number }
interface Share { readonly conversationId: ConversationId; readonly messageId: MessageId; readonly until: number; readonly name: string }

/** Metres between two fixes: flat-earth is plenty at this size. */
export function metresApart(a: { readonly latE7: number; readonly lonE7: number }, b: { readonly latE7: number; readonly lonE7: number }): number {
  const rad = Math.PI / 180 / 10_000_000;
  const dLon = (((b.lonE7 - a.lonE7 + 1_800_000_000) % 3_600_000_000) + 3_600_000_000) % 3_600_000_000 - 1_800_000_000;
  const x = dLon * rad * Math.cos(((a.latE7 + b.latE7) / 2) * rad);
  const y = (b.latE7 - a.latE7) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

export function LiveSharing({ services, chats, location, copy, onOpen }: {
  readonly services: ConversationServices; readonly chats: readonly ConversationSummary[];
  readonly location: ComposerCapture["location"]; readonly copy: LiveCopy; readonly onOpen: (conversationId: ConversationId) => void;
}) {
  const now = useNow(15_000);
  const all: Share[] = chats.flatMap((c) => (c.liveShares ?? []).map((s) => ({ conversationId: c.id, messageId: s.messageId, until: s.until, name: shownName(c) })));
  const running = all.filter((s) => s.until > now);
  const shares = useRef<readonly Share[]>(running);
  shares.current = running;
  const sent = useRef(new Map<MessageId, Sent>());
  const ended = useRef(new Set<MessageId>());
  const [noPlace, setNoPlace] = useState(false);
  const [tries, setTries] = useState(0);

  // Time is up: end it, so the last place is replaced on both sides. Once per share; a failed try is made again next time.
  const over = all.filter((s) => s.until <= now).map((s) => s.messageId).join();
  useEffect(() => {
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    for (const s of all.filter((x) => x.until <= now)) {
      if (ended.current.has(s.messageId)) continue;
      ended.current.add(s.messageId);
      void stopLive(services, s.conversationId, s.messageId, copy.endedNote).then((ok) => {
        if (ok) return;
        ended.current.delete(s.messageId);
        if (live) again ??= setTimeout(() => { setTries((n) => n + 1); }, LIVE_EVERY_MS);
      });
    }
    return () => { live = false; clearTimeout(again); };
  // The ids say when there is something new to end; `tries` that an earlier try failed.
  }, [services, over, tries, copy.endedNote]);

  const active = running.length > 0;
  useEffect(() => {
    if (!active || location === undefined) return undefined;
    let live = true;
    let busy = false;
    const move = async (): Promise<void> => {
      // Only while OM is on screen, as the person was told.
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        let fix: Awaited<ReturnType<typeof location.current>>;
        try { fix = await location.current(); } catch { fix = "unavailable"; }
        if (!live) return;
        setNoPlace(typeof fix === "string");
        if (typeof fix === "string") return;
        const threshold = Math.max(LIVE_MOVE_M, Math.min(fix.accuracyM ?? 0, 200));
        for (const s of shares.current) {
          if (s.until <= Date.now()) continue;
          const last = sent.current.get(s.messageId);
          if (last !== undefined && metresApart(last, fix) < threshold && Date.now() - last.at < LIVE_BEAT_MS) continue;
          const accuracy = fix.accuracyM === undefined ? {} : { accuracyM: Math.min(1_000_000, Math.max(1, Math.round(fix.accuracyM))) };
          const r = resolveIntent(services, "update-live-location", { conversationId: s.conversationId, messageId: s.messageId, latE7: fix.latE7, lonE7: fix.lonE7, ...accuracy });
          if (r.status !== "intent") continue;
          try {
            const handle = await services.client.dispatch(r.intent);
            if ((await firstOutcome(services, handle.operationId)).kind !== "Rejected") sent.current.set(s.messageId, { latE7: fix.latE7, lonE7: fix.lonE7, at: Date.now() });
          } catch { /* the next round tries again */ }
        }
      } finally { busy = false; }
    };
    const first = setTimeout(() => { void move(); }, FIRST_MS);
    const timer = setInterval(() => { void move(); }, LIVE_EVERY_MS);
    const shown = (): void => { void move(); };
    document.addEventListener("visibilitychange", shown);
    return () => { live = false; clearTimeout(first); clearInterval(timer); document.removeEventListener("visibilitychange", shown); };
  }, [services, location, active]);

  const first = running[0];
  if (first === undefined) return null;
  return (
    <div className="om-live-bar" role="status">
      <button type="button" className="om-live-bar__what" onClick={() => { onOpen(first.conversationId); }}>
        <Icon name="pin" />
        <span>{copy.sharing(first.name, running.length - 1)}{noPlace ? `. ${copy.noPlace}` : ""}</span>
      </button>
      <Button variant="secondary" onClick={() => { for (const s of running) void stopLive(services, s.conversationId, s.messageId, copy.endedNote); }}>{copy.stop}</Button>
    </div>
  );
}
