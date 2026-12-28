// SPDX-License-Identifier: MPL-2.0
// Bold, italic and strikethrough as typed: `*bold*`, `_italic_`, `~struck~` (ADR-0413). Core sends them as RichTextV1
// marks and hands a received message back written the same way; this reads them for display, by the rules of Core's
// `markup` module (keep the two alike).
import type { KeyboardEvent } from "react";

export type Mark = "strong" | "emphasis" | "strikethrough";
export interface Style { readonly start: number; readonly end: number; readonly mark: Mark }
export interface Parsed {
  /** The text without the markers that paired. */
  readonly plain: string;
  /** Ranges of `plain`, in characters. */
  readonly styles: readonly Style[];
  /** Where a character position of the input lands in `plain`. */
  readonly shift: (at: number) => number;
}

const MARKS: Readonly<Record<string, Mark>> = { "*": "strong", "_": "emphasis", "~": "strikethrough" };
const MAX_STYLES = 128;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;

/** Character ranges holding an address (`://` or a leading `www.`), where markers are part of the address. */
function addresses(cps: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 0; i <= cps.length; i += 1) {
    if (i < cps.length && !SPACE.test(cps[i] as string)) continue;
    const word = cps.slice(start, i).join("").toLowerCase();
    if (word.includes("://") || word.replace(/^[^\p{L}\p{N}]+/u, "").startsWith("www.")) {
      let head = start;
      while (head < i && (cps[head] as string) in MARKS) head += 1;
      let tail = i;
      while (tail > head && (cps[tail - 1] as string) in MARKS) tail -= 1;
      out.push([head, tail]);
    }
    start = i + 1;
  }
  return out;
}

/** `keep`: character ranges (mentions) left exactly as written. */
export function parseMarkup(text: string, keep: readonly (readonly [number, number])[] = []): Parsed {
  const cps = Array.from(text);
  const shut = [...addresses(cps), ...keep];
  const open: { readonly c: string; readonly at: number }[] = [];
  const pairs: { readonly a: number; readonly b: number; readonly mark: Mark }[] = [];
  cps.forEach((c, i) => {
    if (c === "\n") { open.length = 0; return; }
    const mark = MARKS[c];
    if (mark === undefined || shut.some(([a, b]) => i >= a && i < b)) return;
    const before = cps[i - 1];
    const after = cps[i + 1];
    const edge = (x: string | undefined): boolean => x === undefined || (!WORD.test(x) && x !== c);
    const solid = (x: string | undefined): boolean => x !== undefined && !SPACE.test(x) && x !== c;
    let at = -1;
    if (solid(before) && edge(after)) {
      for (let k = open.length - 1; k >= 0; k -= 1) if (open[k]?.c === c && i > (open[k]?.at ?? i) + 1) { at = k; break; }
    }
    if (at >= 0) {
      if (pairs.length < MAX_STYLES) pairs.push({ a: open[at]?.at ?? 0, b: i, mark });
      open.length = at;
    } else if (edge(before) && solid(after) && !open.some((o) => o.c === c)) {
      open.push({ c, at: i });
    }
  });
  const removed = new Set(pairs.flatMap((p) => [p.a, p.b]));
  const sorted = [...removed].sort((x, y) => x - y);
  const shift = (n: number): number => n - sorted.filter((r) => r < n).length;
  return {
    plain: cps.filter((_, i) => !removed.has(i)).join(""),
    styles: pairs.map((p) => ({ start: shift(p.a + 1), end: shift(p.b), mark: p.mark })).filter((s) => s.start < s.end),
    shift,
  };
}

/** The words alone, for previews and search. */
export const plainOf = (text: string): string => parseMarkup(text).plain;

/** `text` with `marker` put around the selection `[from, to)` (UTF-16 positions, as a text box gives them), and the new selection. */
export function wrapSelection(text: string, from: number, to: number, marker: "*" | "_" | "~"): { readonly text: string; readonly from: number; readonly to: number } | null {
  const picked = text.slice(from, to);
  const inner = picked.trim();
  if (inner === "") return null;
  const lead = picked.length - picked.trimStart().length;
  const a = from + lead;
  const b = a + inner.length;
  return { text: `${text.slice(0, a)}${marker}${inner}${marker}${text.slice(b)}`, from: a + 1, to: b + 1 };
}

/** Ctrl or Cmd with B (bold), I (italic) or Shift+X (struck) puts the markers around the selected words. */
export function formatShortcut(e: KeyboardEvent<HTMLTextAreaElement>, change: (next: string) => void): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  const key = e.key.toLowerCase();
  const marker = e.shiftKey ? (key === "x" ? "~" : null) : key === "b" ? "*" : key === "i" ? "_" : null;
  if (marker === null) return false;
  const box = e.currentTarget;
  const next = wrapSelection(box.value, box.selectionStart, box.selectionEnd, marker);
  if (next === null) return false;
  e.preventDefault();
  change(next.text);
  requestAnimationFrame(() => { box.setSelectionRange(next.from, next.to); });
  return true;
}

const LIST_ITEM = /^( {0,6})(- |([1-9]\d{0,3})\. )/u;
const EMPTY_ITEM = /^ {0,6}(?:-|[1-9]\d{0,3}\.) ?$/u;

/**
 * Enter on a list line that makes a new line: the new line starts with the next marker, and Enter on an empty item takes
 * the marker away instead (ADR-0150). Anywhere else it does nothing and the key works as usual.
 */
export function continueList(e: KeyboardEvent<HTMLTextAreaElement>, change: (next: string) => void): boolean {
  const box = e.currentTarget;
  const { value, selectionStart: from, selectionEnd: to } = box;
  if (from !== to || from === 0) return false;
  const start = value.lastIndexOf("\n", from - 1) + 1;
  const typed = value.slice(start, from);
  const item = LIST_ITEM.exec(typed);
  if (item === null) return false;
  const end = value.indexOf("\n", from);
  const empty = typed === item[0] && value.slice(from, end < 0 ? value.length : end).trim() === "";
  const marker = `\n${item[1] ?? ""}${item[3] === undefined ? "- " : `${String(Number(item[3]) + 1)}. `}`;
  const next = empty ? value.slice(0, start) + value.slice(from) : value.slice(0, from) + marker + value.slice(from);
  const caret = empty ? start : from + marker.length;
  e.preventDefault();
  // Put in the box at once, so the caret is in place before the next letter, however fast it comes.
  box.value = next;
  box.setSelectionRange(caret, caret);
  change(next);
  return true;
}

/** The text to send: a list's last marker with nothing typed after it, left by Enter, is not part of the message. */
export function withoutEmptyItem(text: string): string {
  const cut = text.lastIndexOf("\n");
  if (cut < 0 || !EMPTY_ITEM.test(text.slice(cut + 1))) return text;
  const before = text.slice(0, cut);
  return LIST_ITEM.test(before.slice(before.lastIndexOf("\n") + 1)) ? before : text;
}
