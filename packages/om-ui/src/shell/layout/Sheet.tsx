import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "../primitives/icons";
import { IconButton } from "../primitives/IconButton";
import { Text } from "../primitives/Text";
import { useModalFocus } from "../primitives/focus";
import { usePressHeld } from "../primitives/pressHeld";
import "./sheet.css";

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
 */
export function Sheet({ title, closeLabel, onClose, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, onClose);
  // The panel hangs from the bottom edge (or sits centred), so content changing height moves the close control. Its height is kept while pressed.
  const [height, holdHeight] = usePressHeld<number>();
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
        <header className="om-sheet__head" onPointerDown={(e) => { if (e.button === 0) holdHeight(panel.current?.offsetHeight ?? 0); }}>
          <Text as="h2" size="lg" weight="bold">{title}</Text>
          <IconButton label={closeLabel} icon={<Icon name="close" />} onClick={onClose} />
        </header>
        <div className="om-sheet__body">{children}</div>
        <div data-om-announcer="" />
      </div>
    </div>
  );
}
