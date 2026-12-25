// Message actions on a screen with no hover, such as a phone (ADR-UIUX-0021): messages stay clean, and their actions open
// from the message itself. A tap or a press-and-hold opens the menu (the tap is there because a gesture is never the only
// way to reach an action); a swipe toward the end of the line replies. The menu runs the same actions as the per-message
// buttons, which stay in the page for screen readers and keyboards.
import { useEffect, useRef, useState, type HTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode, type TouchEvent } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon, type IconName } from "../shell/primitives/icons";
import { Sheet } from "../shell/layout/Sheet";
import { DEFAULT_REACTIONS } from "./reactions";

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
/** How far a swipe must go to reply, and how far the bubble follows. */
export const SWIPE_COMMIT_PX = 56;
const SWIPE_MAX_PX = 80;
/** The strip along the leading edge that belongs to Back (`useEdgeSwipeBack`). */
const EDGE_PX = 28;
/** Things inside a message that have their own tap: a link, a button, a player. */
const OWN_TAP = "a, button, input, textarea, select, label, summary, audio, video, form, [role='button'], [role='dialog']";
/** Things with a press-and-hold of their own. A button is not one, so a message that is only a picture can still be held. */
const OWN_HOLD = "a, input, textarea, select, audio, video, form, [role='dialog']";

interface Press { readonly id: number; readonly x0: number; readonly y0: number; swiping: boolean; dx: number; readonly sign: 1 | -1 }

export interface TouchBubbleProps extends HTMLAttributes<HTMLDivElement> {
  /** Without it (a screen that hovers, or a message with no actions) this is a plain bubble. */
  readonly onOpenActions?: (() => void) | undefined;
  readonly onSwipeReply?: (() => void) | undefined;
  readonly children: ReactNode;
}

export function TouchBubble({ onOpenActions, onSwipeReply, children, ...rest }: TouchBubbleProps) {
  const press = useRef<Press | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when a press has already done something (opened the menu, or become a swipe), so the click that follows does not.
  const used = useRef(false);
  const held = useRef(false);
  const touched = useRef(false);
  const typing = useRef(false);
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
  const open = (): void => {
    used.current = true;
    held.current = true;
    press.current = null;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onOpenActions();
  };

  const down = (e: PointerEvent<HTMLDivElement>): void => {
    used.current = false;
    held.current = false;
    touched.current = e.pointerType !== "mouse";
    typing.current = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
    if (!touched.current || !e.isPrimary || own(e.target, e.currentTarget, OWN_HOLD)) return;
    const sign = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
    press.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, swiping: false, dx: 0, sign };
    stopHold();
    hold.current = setTimeout(() => { hold.current = null; open(); }, HOLD_MS);
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    if (p === null || e.pointerId !== p.id) return;
    const dx = (e.clientX - p.x0) * p.sign;
    const dy = e.clientY - p.y0;
    if (!p.swiping) {
      if (Math.abs(dx) <= SLOP_PX && Math.abs(dy) <= SLOP_PX) return;
      stopHold();
      used.current = true; // it moved: not a tap
      const fromEdge = p.sign === 1 ? p.x0 : window.innerWidth - p.x0;
      if (onSwipeReply === undefined || dx <= SLOP_PX || Math.abs(dy) > dx || fromEdge <= EDGE_PX) { press.current = null; return; }
      p.swiping = true;
      e.currentTarget.setAttribute("data-swiping", "true");
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    }
    p.dx = Math.max(0, Math.min(dx, SWIPE_MAX_PX));
    e.currentTarget.style.transform = `translateX(${String(p.dx * p.sign)}px)`;
    e.currentTarget.toggleAttribute("data-armed", p.dx >= SWIPE_COMMIT_PX);
  };
  const up = (e: PointerEvent<HTMLDivElement>): void => {
    stopHold();
    const p = press.current;
    press.current = null;
    if (p === null || !p.swiping) return;
    settle(e.currentTarget);
    if (p.dx >= SWIPE_COMMIT_PX) onSwipeReply?.();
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
    // A tap while typing only puts the keyboard away.
    if (own(e.target, e.currentTarget, OWN_TAP) || typing.current) return;
    onOpenActions();
  };
  // Lifting the finger after a hold must not click whatever the menu has just drawn under it.
  const touchEnd = (e: TouchEvent<HTMLDivElement>): void => {
    if (held.current && e.cancelable) e.preventDefault();
    held.current = false;
  };
  const contextMenu = (e: MouseEvent<HTMLDivElement>): void => {
    // A long press on Android arrives as this; a mouse's right click and a link's own menu are left alone.
    if (!touched.current || own(e.target, e.currentTarget, OWN_HOLD)) return;
    e.preventDefault();
    if (hold.current === null) return;
    stopHold();
    open();
  };

  return (
    <div {...rest} data-touch="" data-replies={onSwipeReply === undefined ? undefined : ""} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onClickCapture={clickFirst} onClick={click} onTouchEnd={touchEnd} onContextMenu={contextMenu}>
      {onSwipeReply === undefined ? null : <span className="om-msg-swipe-cue" aria-hidden="true"><Icon name="reply" size={20} /></span>}
      {children}
    </div>
  );
}

export interface MessageAction {
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly run: () => void;
}

export interface MessageActionsSheetProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly actions: readonly MessageAction[];
  /** The reaction row on top; absent when this message cannot be reacted to. */
  readonly react?: {
    readonly label: string;
    readonly set: (key: string) => string;
    readonly isMine: (key: string) => boolean;
    readonly onPick: (key: string, present: boolean) => void;
    readonly more?: ReactNode;
  } | undefined;
}

export function MessageActionsSheet({ title, closeLabel, onClose, actions, react }: MessageActionsSheetProps) {
  return (
    <Sheet title={title} closeLabel={closeLabel} onClose={onClose}>
      {react === undefined ? null : (
        <div role="group" aria-label={react.label} className="om-msg-actions__reactions">
          {DEFAULT_REACTIONS.map((key) => (
            <button key={key} type="button" className="om-react__choice" aria-label={react.set(key)} aria-pressed={react.isMine(key)} onClick={() => { onClose(); react.onPick(key, !react.isMine(key)); }}>
              <span aria-hidden="true">{key}</span>
            </button>
          ))}
          {react.more}
        </div>
      )}
      <ul className="om-msg-actions">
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
