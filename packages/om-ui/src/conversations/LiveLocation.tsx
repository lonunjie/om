// SPDX-License-Identifier: MPL-2.0
import { useEffect, useState } from "react";
import type { ConversationId, LiveLocationView, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import type { AttachmentCopy } from "./copy";
import { OpenInMaps } from "./OpenInMaps";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

/** A place that was last moved this long ago is said to be old. */
const STALE_MS = 3 * 60_000;

const degrees = (e7: number): string => (e7 / 10_000_000).toFixed(4);

/** The time, re-read often enough for "ended" and "last updated" to stay true. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => { setNow(Date.now()); }, everyMs); return () => { clearInterval(t); }; }, [everyMs]);
  return now;
}

/** Ends a live location; true when Core took it. */
export async function stopLive(s: ConversationServices, conversationId: ConversationId, messageId: MessageId, note: string): Promise<boolean> {
  const r = resolveIntent(s, "stop-live-location", { conversationId, messageId, note });
  if (r.status !== "intent") return false;
  try {
    const handle = await s.client.dispatch(r.intent);
    return (await firstOutcome(s, handle.operationId)).kind !== "Rejected";
  } catch { return false; }
}

/** A live location on its message (ADR-0405). Past its time, or once stopped, no place is shown. */
export function LiveLocationCard({ services, conversationId, messageId, live, outgoing, copy }: {
  readonly services: ConversationServices; readonly conversationId: ConversationId; readonly messageId: MessageId;
  readonly live: LiveLocationView; readonly outgoing: boolean; readonly copy: AttachmentCopy;
}) {
  const now = useNow();
  const [failed, setFailed] = useState(false);
  const words = copy.live;
  const point = live.until > now ? live.point : undefined;
  return (
    <div className="om-loc om-loc--live" role="group" aria-label={words.card} data-live={point === undefined ? "ended" : "on"}>
      <span className="om-loc__icon" aria-hidden="true"><Icon name="pin" /></span>
      <span className="om-loc__meta">
        <span className="om-loc__label">{point === undefined ? words.ended : words.card}</span>
        {point === undefined ? null : (
          <>
            <span className="om-loc__point">{copy.location.point(degrees(point.latE7), degrees(point.lonE7))}{point.accuracyM === undefined ? "" : ` · ${copy.location.accuracy(point.accuracyM)}`}</span>
            <span className="om-loc__accuracy">{words.until(live.until)}{now - live.updatedAt > STALE_MS ? ` · ${words.updated(live.updatedAt)}` : ""}</span>
            {outgoing && live.refused ? <span className="om-loc__accuracy">{words.refused}</span> : null}
            <OpenInMaps services={services} latE7={point.latE7} lonE7={point.lonE7} label={copy.location.openInMaps} />
          </>
        )}
        {point === undefined || !outgoing ? null : (
          <Button variant="quiet" onClick={() => { setFailed(false); void stopLive(services, conversationId, messageId, words.endedNote).then((ok) => { setFailed(!ok); }); }}>{words.stop}</Button>
        )}
        {failed ? <span className="om-loc__accuracy" role="alert">{words.stopFailed}</span> : null}
      </span>
    </div>
  );
}
