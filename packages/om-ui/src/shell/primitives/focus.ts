// SPDX-License-Identifier: MPL-2.0
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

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

/** The writing box that is being taken away right now, with its caret; it lasts only until the screen update that removes it is done. */
let leaving: { readonly chat: string; readonly start: number; readonly end: number } | null = null;

/**
 * For the writing box of a chat: when one box is replaced by another for the same chat in one update (a chat turns out to be a
 * group), the new box takes over focus and caret, or the next keys would go nowhere. Opening another chat takes no focus.
 */
export function useKeepWriting(chat: string, input: RefObject<HTMLTextAreaElement | null>): void {
  useLayoutEffect(() => {
    const el = input.current;
    if (el !== null && leaving?.chat === chat) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(leaving.start, leaving.end);
    }
    leaving = null;
    return () => {
      // Runs before the box leaves the page, so it still has focus here.
      const at = input.current;
      if (at === null || document.activeElement !== at) return;
      const mine = { chat, start: at.selectionStart, end: at.selectionEnd };
      leaving = mine;
      queueMicrotask(() => { if (leaving === mine) leaving = null; });
    };
  }, [chat, input]);
}

/** Choosing a message to answer moves into the writing box, as opening an edit does. A reply already there when the box appears moves nothing. */
export function useFocusOnReply(replyTo: string | undefined, input: RefObject<HTMLTextAreaElement | null>): void {
  const before = useRef(replyTo);
  useEffect(() => {
    if (replyTo === before.current) return;
    before.current = replyTo;
    if (replyTo !== undefined) input.current?.focus({ preventScroll: true });
  }, [replyTo, input]);
}

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex='-1'])";

/** Open modal surfaces, newest last: only the top one answers Escape and Tab. */
const modals: object[] = [];

/**
 * What a modal surface owes the keyboard: Escape closes it, Tab stays inside it, and closing hands focus back to what
 * opened it. Call it after the surface has chosen its first focus, or give that control `autoFocus`.
 */
export function useModalFocus(panel: RefObject<HTMLElement | null>, onClose: () => void): void {
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  useEffect(() => {
    const from = opener.current;
    return () => { if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true }); };
  }, []);
  // On the document, not the panel: a control that disables itself while it works drops focus to the page, and Escape and Tab must still be the surface's.
  const close = useRef(onClose);
  close.current = onClose;
  // A layout effect: listening starts before the surface can be seen, so an Escape pressed the moment it shows is never lost.
  useLayoutEffect(() => {
    const me = {};
    modals.push(me);
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (modals[modals.length - 1] !== me) return;
      if (e.key === "Escape") { e.preventDefault(); close.current(); return; }
      if (e.key !== "Tab" || panel.current === null) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (first === undefined || last === undefined) { e.preventDefault(); panel.current.focus(); return; }
      const inside = at !== null && panel.current.contains(at);
      if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && (at === first || at === panel.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); modals.splice(modals.indexOf(me), 1); };
  }, [panel]);
}

/**
 * For buttons that switch themselves off while they work, which drops focus to the page: call the returned function on
 * the press, and focus returns to that button once `busy` ends, unless it has moved somewhere else meanwhile.
 */
export function useReturnAfterBusy(busy: boolean): () => void {
  const from = useRef<Element | null>(null);
  useEffect(() => {
    if (busy) return;
    const at = from.current;
    if (focusLost() && at instanceof HTMLElement && at !== document.body && at.isConnected) at.focus({ preventScroll: true });
  }, [busy]);
  return () => { from.current = document.activeElement; };
}
