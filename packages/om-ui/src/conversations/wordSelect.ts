// Selecting words of one message (ADR-UIUX-0025): which word is under a finger, in the words of the message only (not the
// quoted block, a sender's name, a file's caption or anything a screen reader alone hears).

/** A word of a message: which of its text nodes, and where in it. */
export interface Word { readonly node: number; readonly start: number; readonly end: number }

/** Words not to pick: hidden from the eye, or covered until the person asks. */
const UNSEEN = ".om-visually-hidden, button.om-richtext__spoiler, [aria-hidden='true']";

export function textNodes(bubble: Element): readonly Text[] {
  const out: Text[] = [];
  for (const body of bubble.querySelectorAll(".om-richtext")) {
    const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const hidden = n.parentElement?.closest(UNSEEN);
      if (n.textContent !== "" && (hidden === null || hidden === undefined || !body.contains(hidden))) out.push(n as Text);
    }
  }
  return out;
}

function segments(text: string): readonly { readonly start: number; readonly end: number; readonly text: string }[] {
  if (typeof Intl.Segmenter === "function") return Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(text), (s) => ({ start: s.index, end: s.index + s.segment.length, text: s.segment }));
  return Array.from(text.matchAll(/\S+/g), (m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
}

/** The word of the message at this point of the screen, or null when the point is on no word. */
export function wordAt(bubble: Element, x: number, y: number): Word | null {
  const range = bubble.ownerDocument.createRange();
  if (typeof range.getClientRects !== "function") return null;
  const nodes = textNodes(bubble);
  for (const [node, text] of nodes.entries()) {
    range.selectNodeContents(text);
    if (!Array.from(range.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) continue;
    for (const s of segments(text.data)) {
      if (s.text.trim() === "") continue;
      range.setStart(text, s.start);
      range.setEnd(text, s.end);
      if (Array.from(range.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return { node, start: s.start, end: s.end };
    }
  }
  return null;
}

/** Selects from the first of the two words to the end of the second, whichever way round they are given. */
export function selectWords(bubble: Element, a: Word, b: Word = a): boolean {
  const nodes = textNodes(bubble);
  const [from, to] = a.node < b.node || (a.node === b.node && a.start <= b.start) ? [a, b] : [b, a];
  const first = nodes[from.node];
  const last = nodes[to.node];
  const selection = bubble.ownerDocument.getSelection();
  if (first === undefined || last === undefined || selection === null) return false;
  const range = bubble.ownerDocument.createRange();
  range.setStart(first, Math.min(from.start, first.length));
  range.setEnd(last, Math.min(to.end, last.length));
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function selectAllWords(bubble: Element): boolean {
  const nodes = textNodes(bubble);
  const last = nodes.at(-1);
  return last === undefined ? false : selectWords(bubble, { node: 0, start: 0, end: 0 }, { node: nodes.length - 1, start: 0, end: last.length });
}
