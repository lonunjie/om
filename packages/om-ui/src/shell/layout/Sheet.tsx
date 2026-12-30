import { useEffect, useRef } from "react";
import type { PointerEvent, ReactNode } from "react";
import { Icon } from "../primitives/icons";
import { IconButton } from "../primitives/IconButton";
import { Text } from "../primitives/Text";
import { useModalFocus } from "../primitives/focus";
import { usePressHeld } from "../primitives/pressHeld";
import "./sheet.css";

/** How far a sheet's header is dragged down before letting go closes it. */
export const SHEET_CLOSE_PX = 80;
/** A sheet sits at the bottom below this width (sheet.css); above it, it is a centred dialog and nothing drags it. */
const AT_BOTTOM = "(max-width: 599.98px)";

export interface SheetProps {
  /** Accessible name and visible heading. */
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/**
 * A sheet: a contextual surface for acting within the current place (COMPONENT_BEHAVIOR_AND_STATES.md s8). It keeps the place visible
 * underneath, returns focus to what opened it, closes with Escape or its close control, and holds Tab inside while it is open.
 * A finger or a pen can also drag a bottom sheet down by its header to close it (ADR-UIUX-0026).
 */
export function Sheet({ title, closeLabel, onClose, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, onClose);
  // The panel hangs from the bottom edge (or sits centred), so content changing height moves the close control. Its height is kept while pressed.
  const [height, holdHeight] = usePressHeld<number>();
  const drag = useRef<{ readonly id: number; readonly y0: number; dy: number } | null>(null);
  const down = (e: PointerEvent<HTMLElement>): void => {
    if (e.button === 0) holdHeight(panel.current?.offsetHeight ?? 0);
    drag.current = null;
    if ((e.pointerType !== "touch" && e.pointerType !== "pen") || !e.isPrimary || typeof matchMedia !== "function" || !matchMedia(AT_BOTTOM).matches) return;
    if (e.target instanceof Element && e.target.closest("button, a, input") !== null) return;
    drag.current = { id: e.pointerId, y0: e.clientY, dy: 0 };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
  };
  const move = (e: PointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (d === null || e.pointerId !== d.id || panel.current === null) return;
    d.dy = Math.max(0, e.clientY - d.y0);
    panel.current.style.transform = `translateY(${String(d.dy)}px)`;
  };
  const up = (e: PointerEvent<HTMLElement>, cancelled: boolean): void => {
    const d = drag.current;
    if (d === null || e.pointerId !== d.id) return;
    drag.current = null;
    // Back first: a sheet that is busy does not close, and must not stay half way down.
    if (panel.current !== null) panel.current.style.transform = "";
    if (!cancelled && d.dy >= SHEET_CLOSE_PX) onClose();
  };
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>("[data-sheet-initial]")?.focus({ preventScroll: true });
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="om-sheet">
      <div className="om-sheet__scrim" aria-hidden="true" onPointerDown={onClose} />
      <div ref={panel} className="om-sheet__panel" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        style={height === null ? undefined : { boxSizing: "border-box", blockSize: height }}>
        {/* Only presses on the header hold it: a re-style under a press further down can lose that press (seen in Firefox). */}
        <header className="om-sheet__head" onPointerDown={down} onPointerMove={move} onPointerUp={(e) => { up(e, false); }} onPointerCancel={(e) => { up(e, true); }}>
          <Text as="h2" size="lg" weight="bold">{title}</Text>
          <IconButton label={closeLabel} icon={<Icon name="close" />} onClick={onClose} />
        </header>
        <div className="om-sheet__body">{children}</div>
        <div data-om-announcer="" />
      </div>
    </div>
  );
}
