// Message actions that open from the message itself (ADR-UIUX-0021, 0025, 0026). What a press does follows the pointer that
// made it, not the screen: with a finger or a pen, a tap or a press-and-hold opens the menu (the tap is there because a gesture
// is never the only way to reach an action), a swipe toward the end of the line replies, and one toward its start shows the
// message's details; with a mouse, a right click opens the same menu and nothing else changes. Keys are in messageKeys.ts.
// The menu runs the same actions as the per-message buttons, which stay in the page for screen readers and keyboards.
import { useEffect, useRef, useState, type HTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode, type TouchEvent } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon, type IconName } from "../shell/primitives/icons";
import { Sheet } from "../shell/layout/Sheet";

const NO_HOVER = "(hover: none)";
const noHoverQuery = (): MediaQueryList | null => (typeof matchMedia === "function" ? matchMedia(NO_HOVER) : null);

/** True where the main pointer cannot hover: the input the window has, not what kind of device it is. */
export function useTouchScreen(): boolean {
  const [touch, setTouch] = useState(() => noHoverQuery()?.matches ?? false);
  useEffect(() => {
    const query = noHoverQuery();
    if (query === null) return;
    const changed = (): void => { setTouch(query.matches); };
    changed();
    query.addEventListener("change", changed);
    return () => { query.removeEventListener("change", changed); };
  }, []);
  return touch;
}

export const HOLD_MS = 450;
export const SLOP_PX = 8;
/** How far a swipe must go to act, and how far the bubble follows. */
export const SWIPE_COMMIT_PX = 56;
const SWIPE_MAX_PX = 80;
/** The strips along the screen's edges that belong to Back (`useEdgeSwipeBack`, and a phone's own Back gesture). */
const EDGE_PX = 28;
/** Things inside a message that have their own tap: a link, a button, a player. */
const OWN_TAP = "a, button, input, textarea, select, label, summary, audio, video, form, [role='button'], [role='dialog']";
/** Things with a press-and-hold of their own. A button is not one, so a message that is only a picture can still be held. */
const OWN_HOLD = "a, input, textarea, select, audio, video, form, [role='dialog']";

interface Press { readonly id: number; readonly x0: number; readonly y0: number; swiping: "reply" | "details" | null; dx: number; readonly sign: 1 | -1 }

/** True where this press was made with a finger or a pen. A pointer that does not say counts as one where nothing can hover. */
export const byFinger = (pointerType: string): boolean => pointerType === "touch" || pointerType === "pen" || (pointerType !== "mouse" && (noHoverQuery()?.matches ?? false));

/** Text of this element is selected, so the browser's own menu (with its Copy) is the one wanted. */
const hasSelection = (within: Element): boolean => {
  const s = typeof document.getSelection === "function" ? document.getSelection() : null;
  return s !== null && !s.isCollapsed && [s.anchorNode, s.focusNode].some((n) => n !== null && within.contains(n));
};

/** Where a message's menu was opened from: the bubble, and the point held (null after a tap), so that word can be selected. */
export interface MessageMenuOrigin {
  readonly element: HTMLElement;
  readonly point: { readonly x: number; readonly y: number } | null;
  /** How it was opened: keys start on the first action, and mouse and keys show the shortcuts. */
  readonly via?: "touch" | "mouse" | "keys" | undefined;
}

export interface TouchBubbleProps extends HTMLAttributes<HTMLDivElement> {
  /** Without it (a message with no actions) this is a plain bubble. */
  readonly onOpenActions?: ((origin: MessageMenuOrigin) => void) | undefined;
  readonly onSwipeReply?: (() => void) | undefined;
  readonly onSwipeDetails?: (() => void) | undefined;
  readonly children: ReactNode;
}

export function TouchBubble({ onOpenActions, onSwipeReply, onSwipeDetails, children, ...rest }: TouchBubbleProps) {
  const press = useRef<Press | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when a press has already done something (opened the menu, or become a swipe), so the click that follows does not.
  const used = useRef(false);
  const held = useRef(false);
  const touched = useRef(false);
  const typing = useRef(false);
  const pressed = useRef(false);
  const selection = useRef(false);
  const stopHold = (): void => { if (hold.current !== null) { clearTimeout(hold.current); hold.current = null; } };
  useEffect(() => stopHold, []);
  if (onOpenActions === undefined) return <div {...rest}>{children}</div>;

  const settle = (el: HTMLElement): void => {
    el.style.transform = "";
    el.removeAttribute("data-swiping");
    el.removeAttribute("data-armed");
  };
  // Not ours: something inside with its own tap or hold, or an overlay drawn from in here that is not really inside.
  const own = (target: EventTarget, within: Element, what: string): boolean => {
    if (!(target instanceof Node) || !within.contains(target)) return true;
    const hit = target instanceof Element ? target.closest(what) : null;
    return hit !== null && within.contains(hit);
  };
  const open = (element: HTMLElement, point: MessageMenuOrigin["point"]): void => {
    pressed.current = false;
    used.current = true;
    held.current = true;
    press.current = null;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onOpenActions({ element, point, via: "touch" });
  };

  const down = (e: PointerEvent<HTMLDivElement>): void => {
    used.current = false;
    held.current = false;
    touched.current = byFinger(e.pointerType);
    pressed.current = true;
    // Asked now: a right click selects the word under it before the menu is asked for, on some systems.
    selection.current = !touched.current && hasSelection(e.currentTarget);
    // A finger's hold must not start the browser's own selection, and a mouse must still select words (conversations.css).
    e.currentTarget.toggleAttribute("data-finger", touched.current);
    // Only where typing brings up a keyboard on the screen: with real keys a tap has nothing to put away.
    typing.current = (noHoverQuery()?.matches ?? false) && (document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement);
    if (!touched.current || !e.isPrimary || own(e.target, e.currentTarget, OWN_HOLD)) return;
    const sign = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
    const element = e.currentTarget;
    const point = { x: e.clientX, y: e.clientY };
    press.current = { id: e.pointerId, x0: point.x, y0: point.y, swiping: null, dx: 0, sign };
    stopHold();
    hold.current = setTimeout(() => { hold.current = null; open(element, point); }, HOLD_MS);
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    if (p === null || e.pointerId !== p.id) return;
    const dx = (e.clientX - p.x0) * p.sign;
    const dy = e.clientY - p.y0;
    if (p.swiping === null) {
      if (Math.abs(dx) <= SLOP_PX && Math.abs(dy) <= SLOP_PX) return;
      stopHold();
      used.current = true; // it moved: not a tap
      const way = dx > 0 ? "reply" : "details";
      // A reply starts clear of the leading edge, details clear of the other one: both edges are Back's.
      const fromLeading = p.sign === 1 ? p.x0 : window.innerWidth - p.x0;
      const fromEdge = way === "reply" ? fromLeading : window.innerWidth - fromLeading;
      const act = way === "reply" ? onSwipeReply : onSwipeDetails;
      if (act === undefined || Math.abs(dx) <= SLOP_PX || Math.abs(dy) > Math.abs(dx) || fromEdge <= EDGE_PX) { press.current = null; return; }
      p.swiping = way;
      e.currentTarget.setAttribute("data-swiping", way);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    }
    p.dx = Math.max(0, Math.min(p.swiping === "reply" ? dx : -dx, SWIPE_MAX_PX));
    const shift = p.dx * p.sign * (p.swiping === "reply" ? 1 : -1);
    e.currentTarget.style.transform = `translateX(${String(shift)}px)`;
    e.currentTarget.toggleAttribute("data-armed", p.dx >= SWIPE_COMMIT_PX);
  };
  const up = (e: PointerEvent<HTMLDivElement>): void => {
    stopHold();
    const p = press.current;
    press.current = null;
    if (p === null || p.swiping === null) return;
    settle(e.currentTarget);
    if (p.dx < SWIPE_COMMIT_PX) return;
    if (p.swiping === "reply") onSwipeReply?.(); else onSwipeDetails?.();
  };
  const cancel = (e: PointerEvent<HTMLDivElement>): void => {
    stopHold();
    press.current = null;
    used.current = true;
    settle(e.currentTarget);
  };
  // Before anything inside sees it: a press that already opened the menu or swiped must not also press what is under it.
  const clickFirst = (e: MouseEvent<HTMLDivElement>): void => {
    if (!used.current) return;
    used.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  const click = (e: MouseEvent<HTMLDivElement>): void => {
    // A click with no press before it comes from assistive technology: it opens the menu where nothing can hover.
    const finger = pressed.current ? touched.current : (noHoverQuery()?.matches ?? false);
    pressed.current = false;
    // A tap while typing only puts the keyboard away.
    if (!finger || own(e.target, e.currentTarget, OWN_TAP) || typing.current) return;
    onOpenActions({ element: e.currentTarget, point: null, via: "touch" });
  };
  // Lifting the finger after a hold must not click whatever the menu has just drawn under it.
  const touchEnd = (e: TouchEvent<HTMLDivElement>): void => {
    if (held.current && e.cancelable) e.preventDefault();
    held.current = false;
  };
  const contextMenu = (e: MouseEvent<HTMLDivElement>): void => {
    // A link's, a field's or a player's own menu is left alone.
    if (own(e.target, e.currentTarget, OWN_HOLD)) return;
    if (!touched.current) {
      // A right click. With words selected, or with Shift, the browser's own menu is the one wanted.
      if (e.shiftKey || selection.current) return;
      e.preventDefault();
      document.getSelection()?.removeAllRanges();
      onOpenActions({ element: e.currentTarget, point: null, via: "mouse" });
      return;
    }
    // A long press on Android arrives as this.
    e.preventDefault();
    if (hold.current === null) return;
    stopHold();
    open(e.currentTarget, { x: e.clientX, y: e.clientY });
  };

  return (
    <div {...rest} data-touch="" data-replies={onSwipeReply === undefined ? undefined : ""} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onClickCapture={clickFirst} onClick={click} onTouchEnd={touchEnd} onContextMenu={contextMenu}>
      {onSwipeReply === undefined ? null : <span className="om-msg-swipe-cue" data-way="reply" aria-hidden="true"><Icon name="reply" size={20} /></span>}
      {onSwipeDetails === undefined ? null : <span className="om-msg-swipe-cue" data-way="details" aria-hidden="true"><Icon name="info" size={20} /></span>}
      {children}
    </div>
  );
}

export interface MessageAction {
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly run: () => void;
  /** The key that does the same on a focused message, shown where the menu was opened with a mouse or keys. */
  readonly hint?: { readonly label: string; readonly keys: string } | undefined;
}

export interface MessageActionsSheetProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly actions: readonly MessageAction[];
}

/** Actions on a row of a list (a chat), as a sheet. A message has its own menu (`MessageMenu`). */
export function MessageActionsSheet({ title, closeLabel, onClose, actions }: MessageActionsSheetProps) {
  return (
    <Sheet title={title} closeLabel={closeLabel} onClose={onClose}>
      {/* The hold that opened this must not bring the browser's menu up over it when the finger lifts (Windows). */}
      <ul className="om-msg-actions" onContextMenu={(e) => { e.preventDefault(); }}>
        {actions.map((a) => (
          <li key={a.key}>
            <Button variant="quiet" className="om-msg-actions__row" onClick={() => { onClose(); a.run(); }}>
              <Icon name={a.icon} size={20} />
              <span>{a.label}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
