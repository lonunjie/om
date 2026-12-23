// SPDX-License-Identifier: MPL-2.0
import { useEffect, useRef, type RefObject } from "react";

/** The control that had focus is gone or switched off, so a keyboard or screen-reader user is left on the page. */
export const focusLost = (): boolean => {
  const at = document.activeElement;
  return at === null || at === document.body || (at instanceof HTMLButtonElement && at.disabled);
};

/**
 * For a small panel that opens in place (a question, an inline form): moves focus into it (to `selector`, else the panel
 * itself) and, when it closes leaving focus nowhere, back to the control that opened it.
 */
export function usePanelFocus<T extends HTMLElement>(selector: string): RefObject<T | null> {
  const panel = useRef<T>(null);
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  useEffect(() => {
    const from = opener.current;
    // An effect, not autoFocus: a closing sheet hands focus back to its own opener first.
    (panel.current?.querySelector<HTMLElement>(selector) ?? panel.current)?.focus({ preventScroll: true });
    return () => { if (focusLost() && from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus({ preventScroll: true }); };
  }, [selector]);
  return panel;
}
