// A chat opens on its newest message and follows new ones while you are at the end or the new one is yours. Reading further up, it
// stays where you are and offers a way back down (no layout shift: MOTION_AND_PERFORMANCE "Layout stability").
import { UNREAD_ID } from "./dividers";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../shell/primitives/icons";

/** Closer to the end than this counts as being at the end. */
export const NEAR_BOTTOM_PX = 160;

/** The nearest ancestor that scrolls, which is the pane around the conversation, not the conversation itself. */
const scrollerOf = (el: HTMLElement): HTMLElement | null => {
  for (let p = el.parentElement; p !== null; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll") return p;
  }
  return null;
};

const calm = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface StickToEnd {
  /** For the element after the last message. */
  readonly end: (el: HTMLDivElement | null) => void;
  /** Reading further up. */
  readonly away: boolean;
  /** Something new arrived below since. */
  readonly fresh: boolean;
  readonly jump: () => void;
}

/**
 * `count`: how much is in the chat (below 0 while it loads). `newestMine`: the newest entry is one this person just sent.
 * `view`: which part of the chat is shown (a group's topic); another one opens at its own end, and nothing in it is new.
 */
export function useStickToEnd(count: number, newestMine: boolean, view = ""): StickToEnd {
  const [el, end] = useState<HTMLDivElement | null>(null);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const atEnd = useRef(true);
  // While our own smooth scroll is on its way, the places it passes are not where the person chose to be.
  const following = useRef(false);
  const lastTop = useRef(0);
  const seen = useRef<number | null>(null);
  const shown = useRef(view);

  useEffect(() => {
    if (el === null) return;
    const scroller = scrollerOf(el);
    if (scroller === null) return;
    const moved = (): void => {
      const top = scroller.scrollTop;
      const near = scroller.scrollHeight - top - scroller.clientHeight < NEAR_BOTTOM_PX;
      // Our own scroll only goes down; a move up is the person taking over.
      if (!near && following.current && top >= lastTop.current) { lastTop.current = top; return; }
      following.current = false;
      lastTop.current = top;
      atEnd.current = near;
      setAway(!near);
      if (near) setFresh(false);
    };
    scroller.addEventListener("scroll", moved, { passive: true });
    return () => { scroller.removeEventListener("scroll", moved); };
  }, [el]);

  const go = (smooth: boolean): void => {
    atEnd.current = true;
    setAway(false);
    setFresh(false);
    if (el === null || typeof el.scrollIntoView !== "function") return;
    following.current = smooth;
    // Where our scroll starts from, also when there is nowhere to go and no scroll is reported.
    lastTop.current = scrollerOf(el)?.scrollTop ?? 0;
    el.scrollIntoView({ block: "end", behavior: smooth ? "smooth" : "auto" });
  };

  useEffect(() => {
    if (el === null || count < 0) return;
    const before = seen.current;
    seen.current = count;
    const other = shown.current !== view;
    shown.current = view;
    // Something unread opens at its line, not past it; otherwise at the end.
    if (before === null) {
      const unread = el.parentElement?.querySelector<HTMLElement>(`#${UNREAD_ID}`);
      if (unread === null || unread === undefined || typeof unread.scrollIntoView !== "function") go(false);
      else unread.scrollIntoView({ block: "start", behavior: "auto" });
    }
    else if (other) go(false);
    else if (count > before) {
      if (newestMine || atEnd.current) go(!calm());
      else setFresh(true);
    }
  }, [el, count, newestMine, view]);

  return { end, away, fresh, jump: () => { go(!calm()); } };
}

export interface JumpCopy {
  /** The button while reading further up. */
  readonly newest: string;
  /** Its words once something new has arrived below. */
  readonly fresh: string;
}

export function JumpToNewest({ state, copy }: { readonly state: StickToEnd; readonly copy: JumpCopy }) {
  return (
    <div className="om-jump">
      {state.away ? (
        <button type="button" className="om-jump__button" aria-label={state.fresh ? copy.fresh : copy.newest} onClick={state.jump}>
          {state.fresh ? <span>{copy.fresh}</span> : null}
          <Icon name="down" size={20} />
        </button>
      ) : null}
    </div>
  );
}
