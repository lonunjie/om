// A "Connect now" code too long for one QR code is shown as a few smaller QR codes, one at a time (ADR-0334 rule 4).
// This is presentation only: the text box and the clipboard still carry the whole code, and a part is just a slice of
// it with its place and a short tag of the whole, so parts of two different codes are not joined by mistake. Core still
// opens the joined code and refuses anything that is not from this contact; nothing here judges a code.

/** Every part starts with this, so a part is told apart from a whole code at once. */
export const PART_PREFIX = "OMPART1:";
/** A code longer than this is split; a usual one stays a single QR code. */
export const SPLIT_ABOVE = 1800;
/** Characters of the code in one part: small enough for a phone camera to read easily. */
export const PART_CHARS = 900;
/** No more parts than this; a longer code is shown as text only. */
export const MAX_PARTS = 8;

/** FNV-1a over the code, 8 hex digits: only to keep parts of different codes apart, never a check of the code. */
function tag(code: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The parts to show for `code`: one entry (the code itself) when it is short enough, empty when it is too long. */
export function splitCode(code: string): readonly string[] {
  if (code.length <= SPLIT_ABOVE) return [code];
  const total = Math.ceil(code.length / PART_CHARS);
  if (total > MAX_PARTS) return [];
  const t = tag(code);
  return Array.from({ length: total }, (_, i) =>
    `${PART_PREFIX}${String(i + 1)}/${String(total)}/${t}:${code.slice(i * PART_CHARS, (i + 1) * PART_CHARS)}`);
}

export interface Part { readonly n: number; readonly total: number; readonly tag: string; readonly body: string }

/** The part in `text`, or null when it is not a part (it may be a whole code). */
export function readPart(text: string): Part | null {
  const t = text.replace(/\s+/gu, "");
  const m = /^OMPART1:([1-9])\/([1-9])\/([0-9a-f]{8}):(.+)$/u.exec(t);
  if (m === null) return null;
  const [, n, total, tg, body] = m;
  const p = { n: Number(n), total: Number(total), tag: tg ?? "", body: body ?? "" };
  return p.n > p.total || p.total > MAX_PARTS ? null : p;
}

/** Collects parts as they are read. `add` returns the whole code once every part is in, otherwise null. */
export class PartCollector {
  private parts = new Map<number, string>();
  private current: { total: number; tag: string } | null = null;

  add(p: Part): string | null {
    if (this.current === null || this.current.tag !== p.tag || this.current.total !== p.total) {
      this.current = { total: p.total, tag: p.tag };
      this.parts = new Map();
    }
    this.parts.set(p.n, p.body);
    if (this.parts.size < p.total) return null;
    const code = Array.from({ length: p.total }, (_, i) => this.parts.get(i + 1) ?? "").join("");
    this.reset();
    return tag(code) === p.tag ? code : null;
  }

  /** How many parts are in, and of how many; null before the first. */
  progress(): { readonly have: number; readonly total: number } | null {
    return this.current === null ? null : { have: this.parts.size, total: this.current.total };
  }

  reset(): void {
    this.parts = new Map();
    this.current = null;
  }
}
