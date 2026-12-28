// SPDX-License-Identifier: MPL-2.0
/**
 * Mentions in the composer (ADR-0222). The draft stays plain text. Choosing a person from the list inserts `@Name` and remembers
 * who it was; at send time each remembered person is looked for in the exact text being sent, so an edit that breaks or removes
 * the words simply drops that mention and a range can never point at the wrong words. Offsets are in code points, as Core counts them.
 */

import { parseMarkup } from "./markup";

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
 * The text as RichTextV1 view nodes: a mention node over each range (ranges that do not fit the text are ignored), and the
 * typed markers read as bold, italic and struck (ADR-0413).
 */
function inlinesOf(text: string, mentions: readonly ShownMention[], youAccount?: string): unknown[] {
  const length = Array.from(text).length;
  const fits: ShownMention[] = [];
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    if (m.start >= (fits.at(-1)?.end ?? 0) && m.end > m.start && m.end <= length) fits.push(m);
  }
  const parsed = parseMarkup(text, fits.map((m) => [m.start, m.end]));
  const cps = Array.from(parsed.plain);
  /** `node` inside every mark that covers all of `a..b`. */
  const marked = (node: unknown, a: number, b: number): unknown =>
    parsed.styles.filter((s) => s.start <= a && s.end >= b).reduce((inner, s) => ({ type: s.mark, children: [inner] }), node);
  const kids: unknown[] = [];
  const words = (a: number, b: number): void => {
    const cuts = [...new Set([a, b, ...parsed.styles.flatMap((s) => [s.start, s.end]).filter((c) => c > a && c < b)])].sort((x, y) => x - y);
    for (let i = 0; i + 1 < cuts.length; i += 1) kids.push(marked({ type: "text", text: cps.slice(cuts[i], cuts[i + 1]).join("") }, cuts[i] as number, cuts[i + 1] as number));
  };
  let at = 0;
  for (const m of fits) {
    const start = parsed.shift(m.start);
    const end = parsed.shift(m.end);
    words(at, start);
    const label = cps.slice(start, end).join("");
    const acct = m.account ?? m.accountId;
    kids.push(marked({ type: "mention", label: label.startsWith("@") ? label.slice(1) : label, ...(acct === undefined ? {} : { personId: acct }), ...(m.me === true || (youAccount !== undefined && acct === youAccount) ? { me: true } : {}) }, start, end));
    at = end;
  }
  words(at, cps.length);
  return kids;
}

export type ShownBlock =
  | { readonly type: "paragraph"; readonly children: readonly unknown[] }
  | { readonly type: "list"; readonly ordered: boolean; readonly values: number[]; readonly items: unknown[][] };

/**
 * The text as RichTextV1 view nodes: a mention node over each range (ranges that do not fit the text are ignored), the
 * typed markers read as bold, italic and struck (ADR-0413), and the lines `lists` names shown as a list, without the
 * typed marker.
 */
export function textWithMentions(text: string, mentions: readonly ShownMention[], youAccount?: string, lists: readonly ShownListLine[] = []): { readonly version: 1; readonly blocks: readonly ShownBlock[] } {
  const paragraph = (words: string, named: readonly ShownMention[]): ShownBlock => {
    const children = inlinesOf(words, named, youAccount);
    if (children.length === 0) children.push({ type: "text", text: "" });
    return { type: "paragraph", children };
  };
  if (lists.length === 0) return { version: 1, blocks: [paragraph(text, mentions)] };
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
    blocks.push(paragraph(words === "" ? " " : words, within(words, starts[shown] ?? 0)));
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
    top.list.items.push(inlinesOf(words, within(words, (starts[item.line] ?? 0) + marker.length), youAccount));
    if (item.ordinal !== undefined) top.list.values.push(item.ordinal);
    shown = item.line + item.lines;
  }
  upTo(lines.length);
  return { version: 1, blocks };
}
