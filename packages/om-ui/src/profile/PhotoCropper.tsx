import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { clampView, PHOTO_MAX_ZOOM, viewSquare, type PhotoSquare, type PhotoView } from "./photo";

export interface PhotoCropCopy {
  readonly title: string;
  /** Names the picture for a screen reader and says how to move it. */
  readonly area: string;
  readonly zoom: string;
  readonly use: string;
  readonly cancel: string;
}

/** The preview is drawn at this many pixels a side; CSS sizes it to the sheet. */
const PREVIEW = 640;
/** An arrow key moves by this part of what is shown. */
const STEP = 1 / 20;
const ZOOM_STEP = 1.15;

/**
 * Choosing the part of a picture that becomes the photo (ADR-UIUX-0028): drag to move, pinch or the slider to zoom. Every
 * gesture has a key: arrows move, plus and minus zoom. The circle shows what contacts will see. Nothing leaves the sheet
 * but the chosen square.
 */
export function PhotoCropper({ picture, copy, onUse, onCancel }: {
  readonly picture: ImageBitmap;
  readonly copy: PhotoCropCopy;
  readonly onUse: (square: PhotoSquare) => void;
  readonly onCancel: () => void;
}) {
  const { width: w, height: h } = picture;
  const [view, setView] = useState<PhotoView>(() => ({ zoom: 1, cx: w / 2, cy: h / 2 }));
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const change = (make: (v: PhotoView) => PhotoView): void => { setView((v) => clampView(w, h, make(v))); };

  useEffect(() => {
    const g = canvas.current?.getContext("2d");
    if (g === null || g === undefined) return;
    const { sx, sy, side } = viewSquare(w, h, view);
    g.imageSmoothingQuality = "high";
    g.clearRect(0, 0, PREVIEW, PREVIEW);
    g.drawImage(picture, sx, sy, side, side, 0, 0, PREVIEW, PREVIEW);
  }, [picture, view, w, h]);

  // A mouse wheel zooms. A native listener, because React's is passive and the sheet would scroll too.
  useEffect(() => {
    const el = stage.current;
    if (el === null) return;
    const wheel = (e: WheelEvent): void => { e.preventDefault(); change((v) => ({ ...v, zoom: v.zoom * Math.exp(-e.deltaY / 500) })); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => { el.removeEventListener("wheel", wheel); };
  }, [w, h]);

  /** Picture pixels for one screen pixel at this zoom. */
  const scale = (zoom: number): number => Math.min(w, h) / zoom / (stage.current?.clientWidth || PREVIEW);

  const down = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const was = pointers.current.get(e.pointerId);
    if (was === undefined) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, now);
    // Two fingers: the gap between them zooms, and their midpoint moves (half of what one finger moved).
    const pinch = other === undefined ? 1 : Math.hypot(now.x - other.x, now.y - other.y) / (Math.hypot(was.x - other.x, was.y - other.y) || 1);
    const share = other === undefined ? 1 : 0.5;
    change((v) => ({
      zoom: v.zoom * pinch,
      cx: v.cx - (now.x - was.x) * share * scale(v.zoom),
      cy: v.cy - (now.y - was.y) * share * scale(v.zoom),
    }));
  };
  const up = (e: PointerEvent<HTMLDivElement>): void => { pointers.current.delete(e.pointerId); };

  const key = (e: KeyboardEvent<HTMLDivElement>): void => {
    const by = (dx: number, dy: number) => (v: PhotoView): PhotoView => {
      const step = (Math.min(w, h) / v.zoom) * STEP;
      return { ...v, cx: v.cx + dx * step, cy: v.cy + dy * step };
    };
    const moves: Readonly<Record<string, (v: PhotoView) => PhotoView>> = {
      ArrowLeft: by(-1, 0), ArrowRight: by(1, 0), ArrowUp: by(0, -1), ArrowDown: by(0, 1),
      "+": (v) => ({ ...v, zoom: v.zoom * ZOOM_STEP }), "=": (v) => ({ ...v, zoom: v.zoom * ZOOM_STEP }), "-": (v) => ({ ...v, zoom: v.zoom / ZOOM_STEP }),
    };
    const made = moves[e.key];
    if (made === undefined) return;
    e.preventDefault();
    change(made);
  };

  return createPortal(
    <Sheet title={copy.title} closeLabel={copy.cancel} onClose={onCancel}>
      <div className="om-crop">
        <div ref={stage} className="om-crop__stage" role="group" aria-label={copy.area} tabIndex={0}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
          <canvas ref={canvas} width={PREVIEW} height={PREVIEW} aria-hidden="true" />
          <span className="om-crop__ring" aria-hidden="true" />
        </div>
        <label className="om-crop__zoom">
          <span>{copy.zoom}</span>
          <input type="range" min={1} max={PHOTO_MAX_ZOOM} step={0.01} value={view.zoom} onChange={(e) => { const zoom = Number(e.target.value); change((v) => ({ ...v, zoom })); }} />
        </label>
        <Button variant="primary" data-sheet-initial="" onClick={() => { onUse(viewSquare(w, h, view)); }}>{copy.use}</Button>
      </div>
    </Sheet>,
    document.body,
  );
}
