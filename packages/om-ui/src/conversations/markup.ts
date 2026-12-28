// SPDX-License-Identifier: MPL-2.0
// Formatting as typed: `*bold*`, `_italic_`, `__underlined__`, `~struck~`, `||spoiler||`, `` `code` `` (ADR-0413,
// ADR-0430), `> ` quote lines and code blocks between ``` fences. Core sends them as RichTextV1 marks and blocks and hands
// a received message back written the same way; this reads them for display, by the rules of Core's `markup` module
// (keep the two alike).
import type { KeyboardEvent } from "react";

export type Mark = "strong" | "emphasis" | "underline" | "strikethrough" | "spoiler" | "code";
export interface Style { readonly start: number; readonly end: number; readonly mark: Mark }
export interface Block { readonly kind: "paragraph" | "quote" | "code"; readonly start: number; readonly end: number }
export interface Parsed {
  /** The text without the markers that paired, quote prefixes and code fences. */
  readonly plain: string;
  /** Ranges of `plain`, in characters. */
  readonly styles: readonly Style[];
  /** Whole lines of `plain`, one after another with one line break. */
  readonly blocks: readonly Block[];
  /** Where a character position of the input lands in `plain`. */
  readonly shift: (at: number) => number;
}

const MARKS: Readonly<Record<string, Mark>> = { "*": "strong", "_": "emphasis", "__": "underline", "~": "strikethrough", "||": "spoiler", "`": "code" };
const MARKERS = "*_~|`";
const MAX_STYLES = 128;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;
const FENCE = "```";
const OPENING_FENCE = /^```[A-Za-z0-9+#._-]{0,32}$/u;
/** What a preview shows in place of hidden words. */
const HIDDEN = "\u2022\u2022\u2022";

const isMarker = (c: string | undefined): boolean => c !== undefined && MARKERS.includes(c);

/** The blocks of `cps` in input positions: a quote keeps its `> ` prefixes and a code block its fences. */
function segments(cps: readonly string[], keep: readonly (readonly [number, number])[]): Block[] {
  const lines: { readonly from: number; readonly to: number; readonly text: string }[] = [];
  let from = 0;
  for (let i = 0; i <= cps.length; i += 1) {
    if (i < cps.length && cps[i] !== "\n") continue;
    lines.push({ from, to: i, text: cps.slice(from, i).join("") });
    from = i + 1;
  }
  const line = (i: number): { readonly from: number; readonly to: number; readonly text: string } => lines[i] ?? { from: 0, to: 0, text: "" };
  const quoted = (i: number): boolean => line(i).text.startsWith("> ");
  const out: { kind: Block["kind"]; start: number; end: number }[] = [];
  let i = 0;
  while (i < lines.length) {
    if (OPENING_FENCE.test(line(i).text)) {
      let close = i + 1;
      while (close < lines.length && line(close).text !== FENCE) close += 1;
      if (close < lines.length) {
        const a = line(i).from;
        const b = line(close).to;
        const words = lines.slice(i + 1, close).some((l) => l.text.trim() !== "");
        if (words && !keep.some(([x, y]) => x < b && y > a)) {
          out.push({ kind: "code", start: a, end: b });
          i = close + 1;
          continue;
        }
      }
    }
    if (quoted(i)) {
      let j = i + 1;
      while (j < lines.length && quoted(j)) j += 1;
      if (lines.slice(i, j).some((l) => l.text.slice(2).trim() !== "")) {
        out.push({ kind: "quote", start: line(i).from, end: line(j - 1).to });
        i = j;
        continue;
      }
    }
    const last = out.at(-1);
    if (last?.kind === "paragraph") last.end = line(i).to;
    else out.push({ kind: "paragraph", start: line(i).from, end: line(i).to });
    i += 1;
  }
  return out;
}

/** Character ranges holding an address (`://` or a leading `www.`), where markers are part of the address. */
function addresses(cps: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 0; i <= cps.length; i += 1) {
    if (i < cps.length && !SPACE.test(cps[i] as string)) continue;
    const word = cps.slice(start, i).join("").toLowerCase();
    if (word.includes("://") || word.replace(/^[^\p{L}\p{N}]+/u, "").startsWith("www.")) {
      let head = start;
      while (head < i && isMarker(cps[head])) head += 1;
      let tail = i;
      while (tail > head && isMarker(cps[tail - 1])) tail -= 1;
      out.push([head, tail]);
    }
    start = i + 1;
  }
  return out;
}

interface Token { readonly at: number; readonly len: number; readonly mark: Mark; readonly opens: boolean; readonly closes: boolean }
interface Pair { readonly a: number; readonly b: number; readonly len: number; readonly mark: Mark }

/** The markers of one line, `from..to`, outside `shut`. */
function tokens(cps: readonly string[], from: number, to: number, shut: readonly (readonly [number, number])[]): Token[] {
  const out: Token[] = [];
  let i = from;
  while (i < to) {
    const c = cps[i] as string;
    let len = 1;
    while (i + len < to && cps[i + len] === c) len += 1;
    const mark = isMarker(c) && len <= 2 ? MARKS[c.repeat(len)] : undefined;
    if (mark !== undefined && !shut.some(([a, b]) => i < b && i + len > a)) {
      const before = cps[i - 1];
      const after = cps[i + len];
      const edge = (x: string | undefined): boolean => x === undefined || (!WORD.test(x) && x !== c);
      const solid = (x: string | undefined): boolean => x !== undefined && !SPACE.test(x) && x !== c;
      out.push({ at: i, len, mark, opens: edge(before) && solid(after), closes: solid(before) && edge(after) });
    }
    i += len;
  }
  return out;
}

/** The pairs of one line. Code is found first; nothing inside it is a marker. */
function pair(line: readonly Token[], out: Pair[]): void {
  const code: [number, number][] = [];
  let openCode: number | null = null;
  for (const t of line) {
    if (t.mark !== "code") continue;
    if (openCode !== null && t.closes) { code.push([openCode, t.at]); openCode = null; }
    else if (openCode === null && t.opens) openCode = t.at;
  }
  const open: Token[] = [];
  for (const t of line) {
    if (out.length >= MAX_STYLES) return;
    if (code.some(([a, b]) => t.at > a && t.at < b)) continue;
    if (t.mark === "code") {
      const found = code.find(([a]) => a === t.at);
      if (found !== undefined) out.push({ a: t.at, b: found[1], len: 1, mark: "code" });
      continue;
    }
    let at = -1;
    if (t.closes) for (let k = open.length - 1; k >= 0; k -= 1) if (open[k]?.mark === t.mark) { at = k; break; }
    if (at >= 0) {
      out.push({ a: open[at]?.at ?? 0, b: t.at, len: t.len, mark: t.mark });
      open.length = at;
    } else if (t.opens && !open.some((o) => o.mark === t.mark)) {
      open.push(t);
    }
  }
}

/** `keep`: character ranges (mentions) left exactly as written. `item`: the words of a list item, which hold no quote or code block. */
export function parseMarkup(text: string, keep: readonly (readonly [number, number])[] = [], item = false): Parsed {
  const cps = Array.from(text);
  const shut = [...addresses(cps), ...keep];
  const blocks = item ? [{ kind: "paragraph" as const, start: 0, end: cps.length }] : segments(cps, keep);
  const removed = new Set<number>();
  const drop = (a: number, b: number): void => { for (let k = a; k < b; k += 1) removed.add(k); };
  const pairs: Pair[] = [];
  for (const block of blocks) {
    const lines: [number, number][] = [];
    let from = block.start;
    for (let i = block.start; i <= block.end; i += 1) {
      if (i < block.end && cps[i] !== "\n") continue;
      lines.push([from, i]);
      from = i + 1;
    }
    if (block.kind === "code") {
      // The fence lines, each with the line break that ties it to the code.
      drop(block.start, lines[1]?.[0] ?? block.start);
      drop(lines[lines.length - 2]?.[1] ?? block.end, block.end);
      continue;
    }
    for (const [start, to] of lines) {
      let at = start;
      if (block.kind === "quote") { drop(at, at + 2); at += 2; }
      pair(tokens(cps, at, to, shut), pairs);
    }
  }
  for (const p of pairs) { drop(p.a, p.a + p.len); drop(p.b, p.b + p.len); }
  const sorted = [...removed].sort((x, y) => x - y);
  const shift = (n: number): number => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((sorted[mid] as number) < n) low = mid + 1; else high = mid;
    }
    return n - low;
  };
  return {
    plain: cps.filter((_, i) => !removed.has(i)).join(""),
    styles: pairs.map((p) => ({ start: shift(p.a + p.len), end: shift(p.b), mark: p.mark })).filter((s) => s.start < s.end),
    blocks: blocks.map((b) => ({ kind: b.kind, start: shift(b.start), end: shift(b.end) })),
    shift,
  };
}

/** Whether there is anything to show other than the words as they are. */
export function isFormatted(text: string): boolean {
  const { styles, blocks } = parseMarkup(text);
  return styles.length > 0 || blocks.some((b) => b.kind !== "paragraph");
}

/**
 * The words alone, for previews and search: without markers, and with hidden words left out. Read the whole message
 * before cutting it short: a cut can take a spoiler's closing marker off.
 */
export function plainOf(text: string): string {
  const { plain, styles } = parseMarkup(text);
  const hidden = styles.filter((s) => s.mark === "spoiler").sort((a, b) => a.start - b.start);
  if (hidden.length === 0) return plain;
  const cps = Array.from(plain);
  let out = "";
  let at = 0;
  for (const s of hidden) {
    if (s.start < at) continue;
    out += cps.slice(at, s.start).join("") + HIDDEN;
    at = s.end;
  }
  return out + cps.slice(at).join("");
}

/** `text` with `marker` put around the selection `[from, to)` (UTF-16 positions, as a text box gives them), and the new selection. */
export function wrapSelection(text: string, from: number, to: number, marker: "*" | "_" | "__" | "~" | "||" | "`"): { readonly text: string; readonly from: number; readonly to: number } | null {
  const picked = text.slice(from, to);
  const inner = picked.trim();
  if (inner === "") return null;
  const lead = picked.length - picked.trimStart().length;
  const a = from + lead;
  const b = a + inner.length;
  return { text: `${text.slice(0, a)}${marker}${inner}${marker}${text.slice(b)}`, from: a + marker.length, to: b + marker.length };
}

/**
 * Ctrl or Cmd with B (bold), I (italic), U (underline), Shift+X (struck), Shift+M (code) or Shift+P (spoiler) puts the
 * markers around the selected words.
 */
export function formatShortcut(e: KeyboardEvent<HTMLTextAreaElement>, change: (next: string) => void): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  const key = e.key.toLowerCase();
  const marker = (e.shiftKey ? { x: "~", m: "`", p: "||" } as const : { b: "*", i: "_", u: "__" } as const) as Readonly<Record<string, "*" | "_" | "__" | "~" | "||" | "`">>;
  const typed = marker[key];
  if (typed === undefined) return false;
  const box = e.currentTarget;
  const next = wrapSelection(box.value, box.selectionStart, box.selectionEnd, typed);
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
