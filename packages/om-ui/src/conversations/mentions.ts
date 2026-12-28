// SPDX-License-Identifier: MPL-2.0
/**
 * Mentions in the composer (ADR-0222). The draft stays plain text. Choosing a person from the list inserts `@Name` and remembers
 * who it was; at send time each remembered person is looked for in the exact text being sent, so an edit that breaks or removes
 * the words simply drops that mention and a range can never point at the wrong words. Offsets are in code points, as Core counts them.
 */

import { parseMarkup, type Parsed, type Style } from "./markup";

export interface MentionCandidate { readonly id: string; readonly name: string; /** A short line after the name, for a choice that is not one person. */ readonly note?: string }
export interface MentionPick { readonly account: string; readonly label: string }
export interface MentionRange { readonly start: number; readonly end: number; readonly account: string }

const MAX_QUERY = 40;
export const MAX_SUGGESTIONS = 6;
const wordChar = /[\p{L}\p{N}_]/u;
const isWord = (c: string | undefined): boolean => c !== undefined && wordChar.test(c);

/** The `@word` that ends at `caret` (UTF-16 index) and starts a word, or null. */
export function activeMentionQuery(text: string, caret: number): { readonly from: number; readonly query: string } | null {
  const upTo = text.slice(0, caret);
  for (let i = upTo.length - 1; i >= 0 && upTo.length - i <= MAX_QUERY + 1; i--) {
    const c = upTo.charAt(i);
    if (c === "@") {
      const before = i === 0 ? undefined : Array.from(upTo.slice(0, i)).pop();
      if (before !== undefined && !/\s/u.test(before) && isWord(before)) return null;
      return { from: i, query: upTo.slice(i + 1) };
    }
    if (/\s/u.test(c)) return null;
  }
  return null;
}

/** Candidates whose name contains the query (case-insensitive), the best starts first, at most `MAX_SUGGESTIONS`. */
export function matchCandidates(all: readonly MentionCandidate[], query: string): readonly MentionCandidate[] {
  const q = query.normalize("NFKC").toLowerCase();
  const rank = (c: MentionCandidate): number => { const n = c.name.normalize("NFKC").toLowerCase(); const i = n.indexOf(q); return i < 0 ? -1 : n.startsWith(q) ? 0 : 1; };
  const found = all.map((c) => ({ c, r: rank(c) })).filter((x) => x.r >= 0).sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name)).map((x) => x.c);
  // `everyone` always has a place, after the people, so Enter on a typed name never picks it (ADR-0396).
  const everyone = found.filter((c) => c.id === EVERYONE);
  return [...found.filter((c) => c.id !== EVERYONE).slice(0, MAX_SUGGESTIONS - everyone.length), ...everyone];
}

/** Replace `[from, caret)` with the mention label and a space; returns the new text, the caret after it and the label. */
export function insertMention(text: string, from: number, caret: number, name: string): { readonly text: string; readonly caret: number; readonly label: string } {
  const label = `@${name}`;
  const next = `${text.slice(0, from)}${label} ${text.slice(caret)}`;
  return { text: next, caret: from + label.length + 1, label };
}

/**
 * The ranges (code points, half-open) of each pick in `text`: its label at a word boundary, not overlapping another. A pick whose
 * label is gone from the text is dropped. Sorted by position, which is what Core requires.
 */
export function mentionRanges(text: string, picks: readonly MentionPick[]): readonly MentionRange[] {
  const cps = Array.from(text);
  const out: MentionRange[] = [];
  for (const p of picks) {
    const label = Array.from(p.label);
    for (let i = 0; i + label.length <= cps.length; i++) {
      if (!label.every((c, k) => cps[i + k] === c)) continue;
      const end = i + label.length;
      if (isWord(cps[i - 1]) || isWord(cps[end])) continue;
      if (out.some((r) => i < r.end && end > r.start)) continue;
      out.push({ start: i, end, account: p.account });
      break;
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The picks behind `ranges` of `text`, to take a message that was set aside back into the box with its mentions. */
export function picksOf(text: string, ranges: readonly MentionRange[]): readonly MentionPick[] {
  const cps = Array.from(text);
  return ranges.map((r) => ({ account: r.account, label: cps.slice(r.start, r.end).join("") })).filter((p) => p.label !== "");
}

/**
 * `@everyone` in a group (ADR-0396) is ordinary text on the wire: each app reads it for itself. It names no account, so it is
 * never sent as a mention node, and an app that does not know it shows the words.
 */
export const EVERYONE = "everyone";
/** Above this many members only an admin's or owner's `@everyone` counts. */
export const EVERYONE_OPEN_TO = 32;

export function mayMentionEveryone(people: readonly { readonly account: string; readonly status: string; readonly admin?: boolean; readonly owner?: boolean }[], account: string): boolean {
  const members = people.filter((p) => p.status === "member");
  const who = members.find((p) => p.account === account);
  return who !== undefined && (members.length <= EVERYONE_OPEN_TO || who.admin === true || who.owner === true);
}

/** Each `@everyone` (any capitals) that stands as its own word and lies outside `taken`, as code-point ranges. */
export function everyoneRanges(text: string, taken: readonly { readonly start: number; readonly end: number }[] = []): readonly { readonly start: number; readonly end: number }[] {
  const cps = Array.from(text);
  const want = `@${EVERYONE}`;
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i + want.length <= cps.length; i++) {
    const end = i + want.length;
    if (cps.slice(i, end).join("").toLowerCase() !== want) continue;
    if (isWord(cps[i - 1]) || isWord(cps[end]) || taken.some((r) => i < r.end && end > r.start)) continue;
    out.push({ start: i, end });
  }
  return out;
}

/** A mention as Core reports it: a code-point range of the text, the person, and whether it names us. */
export interface ShownMention { readonly start: number; readonly end: number; readonly account?: string; readonly accountId?: string; readonly me?: boolean }

/** Lines of a message shown as one list item, as Core reports them (`om.rich-list.v1`, ADR-0150). */
export interface ShownListLine { readonly line: number; readonly lines: number; readonly depth: number; readonly ordinal?: number }

/**
 * The text as RichTextV1 view blocks: paragraphs, quotes and code blocks, a mention node over each range (ranges that do
 * not fit the text are ignored) and the typed markers read as formatting (ADR-0413, ADR-0430).
 */
function blocksOf(text: string, mentions: readonly ShownMention[], youAccount?: string, item = false): ShownBlock[] {
  const length = Array.from(text).length;
  const fits: ShownMention[] = [];
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    if (m.start >= (fits.at(-1)?.end ?? 0) && m.end > m.start && m.end <= length) fits.push(m);
  }
  const keep = fits.map((m): [number, number] => [m.start, m.end]);
  const parsed = parseMarkup(text, keep, item);
  const cps = Array.from(parsed.plain);
  const named = fits.map((m) => ({ ...m, start: parsed.shift(m.start), end: parsed.shift(m.end) }));
  return parsed.blocks.map((b): ShownBlock => {
    if (b.kind === "code") return { type: "code_block", text: cps.slice(b.start, b.end).join("") };
    const children = inlinesOf(parsed, cps, b.start, b.end, named.filter((m) => m.start >= b.start && m.end <= b.end), youAccount);
    if (children.length === 0) children.push({ type: "text", text: "" });
    return { type: b.kind, children };
  });
}

/** The inlines of `from..to` of the plain text; `mentions` are positions of the plain text. */
function inlinesOf(parsed: Parsed, cps: readonly string[], from: number, to: number, mentions: readonly ShownMention[], youAccount?: string): unknown[] {
  const inside = parsed.styles.filter((s) => s.start >= from && s.end <= to);
  const spoilers = inside.filter((s) => s.mark === "spoiler").sort((a, b) => a.start - b.start);
  /** `node` inside every mark that covers all of `a..b`; a spoiler is one node around all it hides, made below. */
  const marked = (node: unknown, a: number, b: number): unknown =>
    inside.filter((s) => s.mark !== "spoiler" && s.mark !== "code" && s.start <= a && s.end >= b).reduce((inner, s) => ({ type: s.mark, children: [inner] }), node);
  const pieces: { readonly at: number; readonly node: unknown }[] = [];
  const words = (a: number, b: number): void => {
    const cuts = [...new Set([a, b, ...inside.flatMap((s) => [s.start, s.end]).filter((c) => c > a && c < b)])].sort((x, y) => x - y);
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const start = cuts[i] as number;
      const end = cuts[i + 1] as number;
      const code = inside.some((s) => s.mark === "code" && s.start <= start && s.end >= end);
      pieces.push({ at: start, node: marked({ type: code ? "code" : "text", text: cps.slice(start, end).join("") }, start, end) });
    }
  };
  let at = from;
  for (const m of mentions) {
    words(at, m.start);
    const label = cps.slice(m.start, m.end).join("");
    const acct = m.account ?? m.accountId;
    pieces.push({ at: m.start, node: marked({ type: "mention", label: label.startsWith("@") ? label.slice(1) : label, ...(acct === undefined ? {} : { personId: acct }), ...(m.me === true || (youAccount !== undefined && acct === youAccount) ? { me: true } : {}) }, m.start, m.end) });
    at = m.end;
  }
  words(at, to);
  const out: unknown[] = [];
  let hidden: { readonly end: number; readonly children: unknown[] } | null = null;
  for (const piece of pieces) {
    if (hidden !== null && piece.at >= hidden.end) hidden = null;
    const spoiler: Style | undefined = hidden === null ? spoilers.find((s) => s.start <= piece.at && piece.at < s.end) : undefined;
    if (spoiler !== undefined) {
      hidden = { end: spoiler.end, children: [] };
      out.push({ type: "spoiler", children: hidden.children });
    }
    (hidden === null ? out : hidden.children).push(piece.node);
  }
  return out;
}

export type ShownBlock =
  | { readonly type: "paragraph" | "quote"; readonly children: readonly unknown[] }
  | { readonly type: "code_block"; readonly text: string }
  | { readonly type: "list"; readonly ordered: boolean; readonly values: number[]; readonly items: unknown[][] };

/**
 * The text as RichTextV1 view nodes: a mention node over each range (ranges that do not fit the text are ignored), the
 * typed markers read as formatting (ADR-0413, ADR-0430), and the lines `lists` names shown as a list, without the typed
 * marker.
 */
export function textWithMentions(text: string, mentions: readonly ShownMention[], youAccount?: string, lists: readonly ShownListLine[] = []): { readonly version: 1; readonly blocks: readonly ShownBlock[] } {
  if (lists.length === 0) return { version: 1, blocks: blocksOf(text, mentions, youAccount) };
  const lines = text.split("\n");
  const starts: number[] = [];
  let count = 0;
  for (const l of lines) { starts.push(count); count += Array.from(l).length + 1; }
  /** The mentions wholly inside `words`, which begins at character `from` of the text, counted from there. */
  const within = (words: string, from: number): ShownMention[] => {
    const to = from + Array.from(words).length;
    return mentions.filter((m) => m.start >= from && m.end <= to).map((m) => ({ ...m, start: m.start - from, end: m.end - from }));
  };
  const blocks: ShownBlock[] = [];
  const open: { readonly depth: number; readonly list: Extract<ShownBlock, { type: "list" }> }[] = [];
  let shown = 0;
  const upTo = (line: number): void => {
    if (line <= shown) return;
    const words = lines.slice(shown, line).join("\n");
    blocks.push(...blocksOf(words === "" ? " " : words, within(words, starts[shown] ?? 0), youAccount));
    open.length = 0;
    shown = line;
  };
  for (const item of lists) {
    const ordered = item.ordinal !== undefined;
    const marker = `${"  ".repeat(item.depth)}${item.ordinal === undefined ? "- " : `${String(item.ordinal)}. `}`;
    if (item.line < shown || item.line + item.lines > lines.length || lines[item.line]?.startsWith(marker) !== true) continue;
    upTo(item.line);
    const words = lines.slice(item.line, item.line + item.lines).join("\n").slice(marker.length);
    while ((open.at(-1)?.depth ?? -1) > item.depth) open.pop();
    if (open.at(-1)?.depth === item.depth && open.at(-1)?.list.ordered !== ordered) open.pop();
    let top = open.at(-1);
    if (top === undefined || top.depth < item.depth) {
      const list: Extract<ShownBlock, { type: "list" }> = { type: "list", ordered, values: [], items: [] };
      if (top === undefined) blocks.push(list);
      else top.list.items.at(-1)?.push(list);
      top = { depth: item.depth, list };
      open.push(top);
    }
    // An item is a paragraph of its own, whatever its words look like.
    top.list.items.push(blocksOf(words, within(words, (starts[item.line] ?? 0) + marker.length), youAccount, true).flatMap((b) => (b.type === "paragraph" ? b.children : [b])));
    if (item.ordinal !== undefined) top.list.values.push(item.ordinal);
    shown = item.line + item.lines;
  }
  upTo(lines.length);
  return { version: 1, blocks };
}
