// The keyboard on messages (ADR-UIUX-0026). One message in the list is a Tab stop, the newest until another is chosen; Up,
// Down, Home and End move between messages; on a focused message, Enter (or Space, the menu key, Shift+F10) opens its menu,
// and a letter runs the action the menu names beside it. Letters work only on a focused message, never while typing.
import { useState, type FocusEvent, type KeyboardEvent } from "react";

export type MessageCommand = "menu" | "reply" | "forward" | "edit" | "info" | "delete" | "copy";

const apple = (): boolean => typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/u.test(navigator.platform);

/** The key shown beside each action in the menu. */
export const keyHint = (command: Exclude<MessageCommand, "menu">): { readonly label: string; readonly keys: string } => {
  switch (command) {
    case "reply": return { label: "R", keys: "R" };
    case "forward": return { label: "F", keys: "F" };
    case "edit": return { label: "E", keys: "E" };
    case "info": return { label: "I", keys: "I" };
    case "delete": return { label: "Del", keys: "Delete" };
    case "copy": return apple() ? { label: "⌘C", keys: "Meta+C" } : { label: "Ctrl+C", keys: "Control+C" };
  }
};

const LETTERS: Readonly<Record<string, MessageCommand>> = { r: "reply", f: "forward", e: "edit", i: "info", delete: "delete", backspace: "delete", enter: "menu", " ": "menu", contextmenu: "menu" };
/** Where arrows belong to what has focus, not to the list. */
const OWN_KEYS = "input, textarea, select, audio, video, [role='dialog'], [role='slider'], .om-react__picker";

export interface MessageKeys {
  /** For the messages shown, in order: 0 for the one that Tab reaches, -1 for the rest. */
  readonly tabStop: (ids: readonly string[]) => (id: string) => 0 | -1;
  readonly listProps: {
    readonly onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    readonly onFocus: (e: FocusEvent<HTMLElement>) => void;
  };
}

/**
 * For a list whose items carry `data-message`. `run` does the command for one message and says whether it did: a command that
 * is not offered for that message is left to the browser.
 */
export function useMessageKeys(run: (id: string, command: MessageCommand, item: HTMLElement) => boolean): MessageKeys {
  const [chosen, setChosen] = useState<string | null>(null);
  const tabStop = (ids: readonly string[]): ((id: string) => 0 | -1) => {
    const current = chosen !== null && ids.includes(chosen) ? chosen : ids[ids.length - 1];
    return (id) => (id === current ? 0 : -1);
  };
  const itemOf = (target: EventTarget): HTMLElement | null => (target instanceof Element ? target.closest<HTMLElement>("[data-message]") : null);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    const item = itemOf(e.target);
    if (item === null || e.defaultPrevented || e.altKey || !(e.target instanceof Element)) return;
    const key = e.key.toLowerCase();
    const onItem = e.target === item;
    if (e.ctrlKey || e.metaKey) {
      // Copy the whole message, unless words are selected: then the browser copies those.
      if (onItem && key === "c" && (document.getSelection?.()?.isCollapsed ?? true) && run(item.dataset.message ?? "", "copy", item)) e.preventDefault();
      return;
    }
    if (key === "arrowup" || key === "arrowdown" || (onItem && (key === "home" || key === "end"))) {
      if (e.target.closest(OWN_KEYS) !== null) return;
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-message]")];
      const at = all.indexOf(item);
      const next = all[key === "home" ? 0 : key === "end" ? all.length - 1 : at + (key === "arrowup" ? -1 : 1)];
      if (next === undefined || next === item) return;
      e.preventDefault();
      next.focus();
      return;
    }
    if (!onItem) return;
    if (key === "escape") {
      const box = item.closest(".om-conv-view")?.querySelector<HTMLElement>(".om-composer textarea");
      if (box !== null && box !== undefined) { e.preventDefault(); box.focus({ preventScroll: true }); }
      return;
    }
    const command = key === "f10" && e.shiftKey ? "menu" : e.shiftKey && key !== "r" && key !== "f" && key !== "e" && key !== "i" ? undefined : LETTERS[key];
    if (command !== undefined && !e.repeat && run(item.dataset.message ?? "", command, item)) e.preventDefault();
  };
  const onFocus = (e: FocusEvent<HTMLElement>): void => {
    const id = itemOf(e.target)?.dataset.message;
    if (id !== undefined) setChosen(id);
  };
  return { tabStop, listProps: { onKeyDown, onFocus } };
}

/** Up in an empty writing box edits your last message, as chat apps do. True when the key asks for that. */
export const asksEditLast = (e: KeyboardEvent<HTMLElement>): boolean =>
  e.key === "ArrowUp" && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.nativeEvent.isComposing
  && e.target instanceof HTMLTextAreaElement && e.target.value === "" && e.target.closest(".om-composer") !== null;
