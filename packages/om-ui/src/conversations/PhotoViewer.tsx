// SPDX-License-Identifier: MPL-2.0
import { useEffect, useRef, useState } from "react";
import { focusLost } from "../shell/primitives/focus";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { AttachmentRefusal, ConversationTimelineItem, MessageId } from "@om/platform-api";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { isPhoto, safeFileName, saveBytes, savedWords } from "./Attachments";
import type { AttachmentCopy } from "./copy";
import type { ConversationServices } from "./services";

export interface Photo { readonly messageId: MessageId; readonly index: number; readonly name: string; readonly mediaType: string }

/** The photos of a chat in the order they were sent: what the viewer can page through. */
export function photosOf(items: readonly Pick<ConversationTimelineItem, "messageId" | "attachments" | "viewOnce" | "presentation">[], fallbackName: string): readonly Photo[] {
  // A view-once picture is never paged to (ADR-0400), nor a file sent in pieces, which is one file (ADR-0422).
  return items.flatMap((item) => (item.viewOnce === undefined && item.presentation?.filePieces === undefined ? item.attachments ?? [] : [])
    .filter((a) => a.state === "remote" && isPhoto(a.mediaType))
    .map((a) => ({ messageId: item.messageId, index: a.index, name: safeFileName(a.filename, fallbackName), mediaType: a.mediaType })));
}

const ZOOM = 2.5;
const MAX_ZOOM = 5;
const SWIPE_PX = 60;
type Loaded = { readonly url: string; readonly bytes: Uint8Array } | { readonly refusal: AttachmentRefusal };
interface View { readonly scale: number; readonly x: number; readonly y: number }
const FIT: View = { scale: 1, x: 0, y: 0 };
type Point = { readonly x: number; readonly y: number };
const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * One photo at a time, full screen: pinch or double-tap to zoom, swipe to the next, save. Every gesture also has a button or a
 * key. A photo is fetched only when it is shown (fetching tells the sender's delivery service that you looked), so none is
 * fetched ahead, and what was fetched is dropped on close.
 */
export function PhotoViewer({ services, photos, start, copy, onClose }: {
  readonly services: ConversationServices; readonly photos: readonly Photo[]; readonly start: { readonly messageId: MessageId; readonly index: number };
  readonly copy: AttachmentCopy; readonly onClose: () => void;
}) {
  const [at, setAt] = useState(start);
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Loaded>>(new Map());
  const [view, setView] = useState<View>(FIT);
  const [note, setNote] = useState("");
  /** Counts saves and page turns, so a host saver's late answer is never said over another picture. */
  const turn = useRef(0);
  const urls = useRef<string[]>([]);
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; for (const u of urls.current) URL.revokeObjectURL(u); urls.current = []; asked.current.clear(); };
  }, []);
  const position = photos.findIndex((p) => p.messageId === at.messageId && p.index === at.index);
  const photo = photos[position];
  // A picture that was deleted or has disappeared closes the viewer: it is never swapped for another one.
  const gone = photo === undefined;
  useEffect(() => { if (gone) onClose(); }, [gone, onClose]);
  const key = photo === undefined ? "" : `${photo.messageId}:${String(photo.index)}`;
  const current = loaded.get(key);

  useEffect(() => {
    const api = services.client.attachments;
    if (photo === undefined || api === undefined || asked.current.has(key)) return;
    asked.current.add(key);
    const put = (value: Loaded): void => { setLoaded((m) => new Map(m).set(key, value)); };
    api.open(services.ctx, photo.messageId, photo.index).then((r) => {
      if (!alive.current) return;
      if (!r.ok) { put({ refusal: r.refusal }); return; }
      const url = URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: photo.mediaType }));
      urls.current.push(url);
      put({ url, bytes: r.bytes });
    }).catch(() => { if (alive.current) put({ refusal: { error: "unavailable" } }); });
  }, [services, photo, key]);

  const go = (by: number): void => {
    const next = photos[position + by];
    if (next === undefined) return;
    // A picture that could not be fetched is asked for again when the person comes back to it.
    if (current !== undefined && "refusal" in current) {
      asked.current.delete(key);
      setLoaded((m) => { const kept = new Map(m); kept.delete(key); return kept; });
    }
    setAt({ messageId: next.messageId, index: next.index });
    setView(FIT);
    turn.current += 1;
    setNote("");
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === "ArrowLeft") goRef.current(-1); else if (e.key === "ArrowRight") goRef.current(1);
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, []);

  // ---- touch: one finger pans a zoomed photo or swipes to the next, two pinch ----
  const stage = useRef<HTMLDivElement>(null);
  // A mouse wheel, or a trackpad pinch (which arrives as one), zooms as two fingers do. Not passive: the page must not zoom or scroll.
  const wheelRef = useRef<(dy: number, pinch: boolean) => void>(() => undefined);
  const shown = photo !== undefined;
  useEffect(() => {
    const el = stage.current;
    if (el === null) return;
    const onWheel = (e: WheelEvent): void => { e.preventDefault(); wheelRef.current(e.deltaY * (e.deltaMode === 1 ? 16 : 1), e.ctrlKey); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); };
  }, [shown]);
  const points = useRef(new Map<number, Point>());
  const from = useRef<{ readonly point: Point; readonly view: View; readonly spread: number } | null>(null);
  const clamp = (v: View): View => {
    if (v.scale <= 1) return FIT;
    const maxX = ((stage.current?.clientWidth ?? 0) * (v.scale - 1)) / 2;
    const maxY = ((stage.current?.clientHeight ?? 0) * (v.scale - 1)) / 2;
    return { scale: v.scale, x: Math.max(-maxX, Math.min(maxX, v.x)), y: Math.max(-maxY, Math.min(maxY, v.y)) };
  };
  wheelRef.current = (dy, pinch) => {
    setView((v) => clamp({ ...v, scale: Math.min(MAX_ZOOM, Math.max(1, v.scale * Math.exp(-dy * (pinch ? 0.01 : 0.002)))) }));
  };
  const begin = (): void => {
    const [a, b] = [...points.current.values()];
    from.current = a === undefined ? null : { point: a, view, spread: b === undefined ? 0 : apart(a, b) };
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>): void => {
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!points.current.has(e.pointerId)) return;
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...points.current.values()];
    const s = from.current;
    if (a === undefined || s === null) return;
    if (b !== undefined && s.spread > 0) setView(clamp({ ...s.view, scale: Math.min(MAX_ZOOM, Math.max(1, s.view.scale * (apart(a, b) / s.spread))) }));
    else if (s.view.scale > 1) setView(clamp({ scale: s.view.scale, x: s.view.x + a.x - s.point.x, y: s.view.y + a.y - s.point.y }));
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const s = from.current;
    const alone = points.current.size === 1;
    points.current.delete(e.pointerId);
    if (alone && s !== null && s.spread === 0 && s.view.scale === 1 && e.type === "pointerup") {
      const dx = e.clientX - s.point.x;
      if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(e.clientY - s.point.y)) go(dx < 0 ? 1 : -1);
    }
    begin();
  };

  const save = (bytes: Uint8Array, name: string): void => {
    const mine = ++turn.current;
    const out = saveBytes(bytes, name);
    if (typeof out === "boolean") { setNote(out ? copy.downloaded : ""); return; }
    setNote("");
    const say = (words: string): void => { if (alive.current && turn.current === mine) setNote(words); };
    out.then((answer) => { say(savedWords(answer, copy)); }, () => { say(copy.notSaved); });
  };

  // At either end the button just pressed switches off: move to the other one.
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => { if (turn.current > 0 && focusLost()) actions.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true }); }, [position]);

  const p = copy.photo;
  const zoomed = view.scale > 1;
  const toggle = (): void => { setView(zoomed ? FIT : { scale: ZOOM, x: 0, y: 0 }); };
  if (photo === undefined) return null;
  return (
    <div className="om-photo">
      <Sheet title={p.title(position + 1, photos.length)} closeLabel={p.close} onClose={onClose}>
        <div ref={stage} className="om-photo__stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} onDoubleClick={toggle}>
          {current === undefined ? <p role="status">{copy.downloading}</p>
            : "refusal" in current ? <p role="alert">{copy.refusal(current.refusal)}</p>
              : <img className="om-photo__image" src={current.url} alt={photo.name} draggable={false} style={{ transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})` }} />}
        </div>
        <div ref={actions} className="om-photo__actions">
          {photos.length < 2 ? null : <Button variant="quiet" disabled={position === 0} onClick={() => { go(-1); }}>{p.previous}</Button>}
          {photos.length < 2 ? null : <Button variant="quiet" disabled={position === photos.length - 1} onClick={() => { go(1); }}>{p.next}</Button>}
          <Button variant="quiet" aria-pressed={zoomed} onClick={toggle}>{p.zoom}</Button>
          <Button variant="secondary" disabled={current === undefined || "refusal" in current} onClick={() => { if (current !== undefined && !("refusal" in current)) save(current.bytes, photo.name); }}>{p.save}</Button>
        </div>
        <p className="om-photo__note" role="status">{note}</p>
        {/* The dialog's new name is not read out on its own when the picture changes. */}
        <VisuallyHidden role="status">{p.title(position + 1, photos.length)}</VisuallyHidden>
      </Sheet>
    </div>
  );
}
