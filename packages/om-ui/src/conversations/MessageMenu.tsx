// A message's menu (ADR-UIUX-0025, 0026): the message is lifted over the dimmed chat, with its reactions above it and its
// actions below. A finger opens it with a tap or a hold, a mouse with a right click, the keyboard with Enter. The words held are selected, so that part of a message can be copied; a tap on another word
// stretches the selection to it. The lifted message is a still copy of the bubble: nothing in it can be pressed.
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { useModalFocus } from "../shell/primitives/focus";
import type { ConversationCopy } from "./copy";
import { EmojiSheet } from "./EmojiSheet";
import { EmojiUseContext, ownEmoji } from "./emojiUse";
import { DEFAULT_REACTIONS } from "./reactions";
import type { MessageAction, MessageMenuOrigin } from "./touchActions";
import { selectAllWords, selectWords, textNodes, wordAt, type Word } from "./wordSelect";

/** How many of the person's own emoji sit under the common ones. */
const OWN_ON_ROW = 5;
const EDGE = 8;

export interface MessageMenuProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly actions: readonly MessageAction[];
  /** The bubble the menu was opened from, and where it was held (null after a tap). */
  readonly origin: MessageMenuOrigin;
  readonly direction: "incoming" | "outgoing";
  /** Changes when the message does, so that the lifted copy is taken again. */
  readonly version: string;
  /** The reaction rows; absent when this message cannot be reacted to. */
  readonly react?: {
    readonly copy: ConversationCopy["react"];
    readonly isMine: (key: string) => boolean;
    readonly onPick: (key: string, present: boolean) => void;
    readonly more?: ReactNode;
  } | undefined;
  /** Selecting part of the words; absent where the message's words may not be copied. */
  readonly select?: {
    readonly copyLabel: string;
    readonly allLabel: string;
    readonly onCopy: (text: string) => void;
  } | undefined;
}

export function MessageMenu(props: MessageMenuProps) {
  const [picking, setPicking] = useState(false);
  const { react } = props;
  if (picking && react !== undefined) return <EmojiSheet copy={react.copy.any} set={react.copy.set} isMine={react.isMine} onPick={react.onPick} onClose={props.onClose} />;
  return createPortal(<Floating {...props} onMoreEmoji={() => { setPicking(true); }} />, document.body);
}

/** A copy of the bubble that only shows: no ids, no links, nothing that can be pressed or played. */
function liftedCopy(source: HTMLElement, width: number): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  for (const name of ["id", "style", "data-touch", "data-finger", "data-replies", "data-swiping", "data-armed"]) copy.removeAttribute(name);
  if (width > 0) copy.style.inlineSize = `${String(width)}px`;
  copy.querySelectorAll(".om-msg-swipe-cue").forEach((el) => { el.remove(); });
  copy.querySelectorAll("[id]").forEach((el) => { el.removeAttribute("id"); });
  copy.querySelectorAll("a").forEach((el) => { el.removeAttribute("href"); });
  copy.querySelectorAll("audio, video").forEach((el) => { el.removeAttribute("autoplay"); });
  copy.querySelectorAll("a, button, input, textarea, select, audio, video, summary, [tabindex]").forEach((el) => { el.setAttribute("tabindex", "-1"); });
  // A drawing is not carried by a copy of the page: draw it again.
  const drawn = source.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((el, i) => {
    const from = drawn[i];
    if (from !== undefined && from.width > 0 && from.height > 0) el.getContext("2d")?.drawImage(from, 0, 0);
  });
  return copy;
}

/** Puts the lifted message where it was, as near as the reactions above and the actions below allow. */
function place(panel: HTMLElement, lift: HTMLElement, at: DOMRect): void {
  const first = panel.firstElementChild as HTMLElement;
  const last = panel.lastElementChild as HTMLElement;
  first.style.marginBlockStart = "0";
  const width = window.innerWidth;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const left = at.left + at.width / 2 <= width / 2;
  const rtl = getComputedStyle(panel).direction === "rtl";
  panel.style.alignItems = left !== rtl ? "flex-start" : "flex-end";
  const side = Math.max(EDGE, Math.min(left ? at.left : width - at.right, width / 2));
  panel.style.paddingLeft = `${String(left ? side : EDGE)}px`;
  panel.style.paddingRight = `${String(left ? EDGE : side)}px`;
  const above = lift.offsetTop - first.offsetTop;
  const content = last.offsetTop + last.offsetHeight - first.offsetTop;
  const top = Math.max(0, Math.min(at.top - above - first.offsetTop, height - content - first.offsetTop - EDGE));
  first.style.marginBlockStart = `${String(top)}px`;
  lift.style.setProperty("--om-lift-from", `${String(at.top - lift.getBoundingClientRect().top)}px`);
}

function Floating({ title, closeLabel, onClose, actions, origin, direction, version, react, select, onMoreEmoji }: MessageMenuProps & { readonly onMoreEmoji: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const lift = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const anchor = useRef<Word | null>(null);
  const [picked, setPicked] = useState("");
  const [hasWords, setHasWords] = useState(false);
  const use = useContext(EmojiUseContext);
  // Taken once: a pick made while the menu is open must not move the buttons under the finger.
  const [own] = useState(() => (use === null ? [] : ownEmoji(use.history, OWN_ON_ROW, Date.now(), DEFAULT_REACTIONS)));
  const selectable = select !== undefined;
  useModalFocus(panel, onClose);
  // Keys land on the first action, a mouse on the menu itself, so that typing does not go on into the writing box behind it.
  // A finger's menu takes no focus, which could drop the word selected under it.
  useEffect(() => {
    if (origin.via === "keys") panel.current?.querySelector<HTMLElement>(".om-msg-menu__actions button")?.focus({ preventScroll: true });
    else if (origin.via === "mouse") panel.current?.focus({ preventScroll: true });
  }, []);
  const arrows = (e: KeyboardEvent<HTMLDivElement>): void => {
    const by = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (by === 0 && e.key !== "Home" && e.key !== "End") return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : at < 0 ? (by > 0 ? 0 : items.length - 1) : (at + by + items.length) % items.length;
    items[next]?.focus();
  };
  // A right click beside the menu closes it; a finger lifting after a hold must not bring the browser's menu up (Windows).
  const contextMenu = (e: MouseEvent<HTMLDivElement>): void => {
    if (e.target === e.currentTarget) { e.preventDefault(); onClose(); return; }
    const type = (e.nativeEvent as { readonly pointerType?: string }).pointerType;
    if (type === "touch" || type === "pen") e.preventDefault();
  };

  const bubble = (): Element | null => host.current?.firstElementChild ?? null;
  const read = (): void => {
    const selection = document.getSelection();
    // A press elsewhere (on Copy) may move the selection away: what was picked in the message stands.
    if (selection === null || selection.anchorNode === null || host.current?.contains(selection.anchorNode) !== true) return;
    setPicked(selection.isCollapsed ? "" : selection.toString());
  };

  useLayoutEffect(() => {
    const source = origin.element;
    const into = host.current;
    const box = panel.current;
    const lifted = lift.current;
    if (into === null || box === null || lifted === null) return;
    const rect = source.getBoundingClientRect();
    const held = origin.point === null || !selectable ? null : wordAt(source, origin.point.x, origin.point.y);
    const copy = liftedCopy(source, rect.width);
    into.replaceChildren(copy);
    source.style.visibility = "hidden";
    setPicked("");
    setHasWords(textNodes(copy).length > 0);
    place(box, lifted, rect);
    anchor.current = held;
    if (held !== null && selectWords(copy, held)) read();
    const again = (): void => { place(box, lifted, source.getBoundingClientRect()); };
    window.addEventListener("resize", again);
    return () => {
      window.removeEventListener("resize", again);
      source.style.visibility = "";
      const selection = document.getSelection();
      if (selection !== null && selection.anchorNode !== null && into.contains(selection.anchorNode)) selection.removeAllRanges();
      into.replaceChildren();
    };
  }, [origin, version, selectable]);

  useEffect(() => {
    document.addEventListener("selectionchange", read);
    return () => { document.removeEventListener("selectionchange", read); };
  }, []);

  /** A tap on a word of the lifted message selects from the word held (or first tapped) to that one. */
  const stretch = (e: MouseEvent): void => {
    const el = bubble();
    if (!selectable || el === null) return;
    const word = wordAt(el, e.clientX, e.clientY);
    if (word === null) return;
    anchor.current ??= word;
    if (selectWords(el, anchor.current, word)) read();
  };

  const choice = (key: string, state: NonNullable<MessageMenuProps["react"]>) => (
    <button key={key} type="button" className="om-react__choice" aria-label={state.copy.set(key)} aria-pressed={state.isMine(key)} onClick={() => { onClose(); state.onPick(key, !state.isMine(key)); }}>
      <span aria-hidden="true">{key}</span>
    </button>
  );
  const more = react === undefined ? null : (
    <button type="button" className="om-react__choice" aria-label={react.copy.any.more} aria-haspopup="dialog" onClick={onMoreEmoji}><Icon name="plus" size={20} /></button>
  );

  return (
    <div className="om-msg-menu" data-direction={direction}>
      <div className="om-msg-menu__scrim" aria-hidden="true" />
      <div ref={panel} className="om-msg-menu__panel" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={arrows} onContextMenu={contextMenu}>
        {react === undefined ? null : (
          <div role="group" aria-label={react.copy.picker} className="om-msg-menu__reactions">
            <div className="om-msg-menu__row">{DEFAULT_REACTIONS.map((key) => choice(key, react))}{own.length === 0 ? more : null}</div>
            {own.length === 0 ? null : <div className="om-msg-menu__row">{own.map((key) => choice(key, react))}{more}</div>}
            {react.more}
          </div>
        )}
        <div ref={lift} className="om-conv-view om-msg-menu__lift" data-selectable={selectable ? "" : undefined} onClick={stretch}>
          <div className="om-conv-view__timeline">
            <div ref={host} className="om-conv-view__item" data-direction={direction} data-last="true" />
          </div>
        </div>
        {!selectable || !hasWords ? null : (
          <div className="om-msg-menu__select">
            {picked === "" ? null : <Button variant="primary" onPointerDown={(e) => { e.preventDefault(); }} onClick={() => { onClose(); select.onCopy(picked); }}>{select.copyLabel}</Button>}
            <Button onClick={() => { const el = bubble(); if (el !== null && selectAllWords(el)) read(); }}>{select.allLabel}</Button>
          </div>
        )}
        <ul className="om-msg-actions om-msg-menu__actions">
          {actions.map((a) => (
            <li key={a.key}>
              <Button variant="quiet" className="om-msg-actions__row" aria-keyshortcuts={a.hint?.keys} onClick={() => { onClose(); a.run(); }}>
                <Icon name={a.icon} size={20} />
                <span>{a.label}</span>
                {a.hint === undefined || origin.via === undefined || origin.via === "touch" ? null : <kbd className="om-msg-actions__key" aria-hidden="true">{a.hint.label}</kbd>}
              </Button>
            </li>
          ))}
        </ul>
        <Button className="om-msg-menu__close" onClick={onClose}><Icon name="close" size={18} />{closeLabel}</Button>
      </div>
    </div>
  );
}
