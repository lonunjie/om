// SPDX-License-Identifier: MPL-2.0
import { useEffect, useId, useRef, useState } from "react";
import type { PickedFile } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import type { ExpressiveSurface } from "./host";
import { drawSticker, encodeSticker, readPicture, wholeZoom, withoutBackground, type Framing } from "./stickerImage";

const NAME_MAX = 64;
const PICTURE_MAX_BYTES = 20 * 1024 * 1024;
const STEP = 0.04;

/** Pick a picture, frame it in the square, name it, save it (ADR-0474). Nothing leaves the device. */
export function MakeSticker({ surface, disabled, onSave, onError }: {
  readonly surface: ExpressiveSurface;
  readonly disabled: boolean;
  readonly onSave: (label: string, webp: Uint8Array) => void;
  readonly onError: (status: string) => void;
}) {
  const { copy, files } = surface;
  const [picture, setPicture] = useState<{ plain: HTMLCanvasElement; cut: HTMLCanvasElement | null } | null>(null);
  const [clear, setClear] = useState(false);
  const [framing, setFraming] = useState<Framing>({ zoom: 1, x: 0, y: 0 });
  const [name, setName] = useState("");
  const [encoding, setEncoding] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const mounted = useRef(false);
  const nameId = useId(), zoomId = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const shown = picture === null ? null : clear && picture.cut !== null ? picture.cut : picture.plain;
  useEffect(() => {
    if (canvas.current !== null && shown !== null) drawSticker(canvas.current, shown, framing);
  }, [shown, framing]);

  const open = async (file: PickedFile) => {
    if (file.size > PICTURE_MAX_BYTES) { onError(copy.pictureFailed); return; }
    try {
      const plain = await readPicture(await file.bytes(), file.mimeType);
      if (!mounted.current) return;
      setPicture({ plain, cut: null });
      setClear(false);
      setFraming({ zoom: 1, x: 0, y: 0 });
      onError("");
    } catch { if (mounted.current) onError(copy.pictureFailed); }
  };
  const move = (dx: number, dy: number) => {
    const clamp = (value: number) => Math.max(-1, Math.min(1, value));
    setFraming((f) => ({ ...f, x: clamp(f.x + dx), y: clamp(f.y + dy) }));
  };
  const save = async () => {
    if (shown === null) return;
    setEncoding(true);
    const webp = await encodeSticker(shown, framing).catch(() => null);
    if (!mounted.current) return;
    setEncoding(false);
    if (webp === null) onError(copy.stickerUnsupported);
    else onSave(name.trim() === "" ? copy.stickerNameDefault : name.trim(), webp);
  };

  return <div className="om-sticker-maker">
    {files === undefined ? null : <Button variant={picture === null ? "primary" : "quiet"} disabled={disabled} onClick={() => {
      void files.pick({ accept: ["image/*"], multiple: false }).then(([file]) => {
        if (file !== undefined && mounted.current) return open(file);
        return undefined;
      }).catch(() => { if (mounted.current) onError(copy.pictureFailed); });
    }}>{copy.choosePicture}</Button>}
    {picture === null ? <p>{copy.makeHint}</p> : <>
      <canvas ref={canvas} width={256} height={256} className="om-sticker-maker__frame" tabIndex={0} role="img" aria-label={copy.framing}
        onPointerDown={(event) => { drag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={(event) => {
          const from = drag.current;
          if (from === null) return;
          const side = event.currentTarget.getBoundingClientRect().width || 256;
          move((event.clientX - from.x) / side, (event.clientY - from.y) / side);
          drag.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onKeyDown={(event) => {
          const step: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };
          const by = step[event.key];
          if (by === undefined) return;
          event.preventDefault();
          move(...by);
        }} />
      <p>{copy.framing}</p>
      <label htmlFor={zoomId}>{copy.zoom}</label>
      <input id={zoomId} type="range" min={wholeZoom(picture.plain)} max={4} step={0.01} value={framing.zoom}
        onChange={(event) => { const zoom = Number(event.currentTarget.value); setFraming((f) => ({ ...f, zoom })); }} />
      <label className="om-sticker-maker__check">
        <input type="checkbox" checked={clear} onChange={(event) => {
          const on = event.currentTarget.checked;
          setClear(on);
          if (on && picture.cut === null) setPicture({ plain: picture.plain, cut: withoutBackground(picture.plain) });
        }} />
        {copy.removeBackground}
      </label>
      <label htmlFor={nameId}>{copy.stickerName}</label>
      <input id={nameId} className="om-sticker-maker__name" maxLength={NAME_MAX} value={name} placeholder={copy.stickerNameDefault}
        onChange={(event) => { setName(event.currentTarget.value); }} />
      <Button variant="primary" disabled={disabled || encoding} onClick={() => { void save(); }}>{copy.saveSticker}</Button>
    </>}
  </div>;
}
