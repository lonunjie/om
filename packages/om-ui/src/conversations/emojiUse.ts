// Which emoji this person reacts with, so the message menu can offer them (ADR-UIUX-0025). Private presentation state: the host
// keeps it sealed on this device, per identity; it is never sent, synced or backed up, and "Clear recent emoji" empties it.
import { createContext } from "react";

/** One emoji and how much it has been used: a score that halves every `HALF_LIFE_MS`, as of `at`. */
export interface EmojiUsed { readonly k: string; readonly s: number; readonly at: number }
export type EmojiHistory = readonly EmojiUsed[];

export interface EmojiUse {
  readonly history: EmojiHistory;
  readonly record: (emoji: string) => void;
  readonly clear: () => void;
}

export const EmojiUseContext = createContext<EmojiUse | null>(null);

export const MAX_EMOJI_HISTORY = 64;
const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SCORE = 1000;

const weight = (e: EmojiUsed, now: number): number => e.s * 0.5 ** (Math.max(0, now - e.at) / HALF_LIFE_MS);

/** The history with one more use of `emoji`; the least used goes when the list is full. */
export function recordEmoji(history: EmojiHistory, emoji: string, now: number): EmojiHistory {
  const had = history.find((e) => e.k === emoji);
  const next: EmojiUsed = { k: emoji, s: Math.min(MAX_SCORE, (had === undefined ? 0 : weight(had, now)) + 1), at: now };
  const rest = history.filter((e) => e.k !== emoji).sort((a, b) => weight(b, now) - weight(a, now)).slice(0, MAX_EMOJI_HISTORY - 1);
  return [next, ...rest];
}

/** Up to `limit` of the person's own emoji, none of `skip`: the one used last, then the most used. */
export function ownEmoji(history: EmojiHistory, limit: number, now: number, skip: readonly string[]): readonly string[] {
  const own = history.filter((e) => !skip.includes(e.k));
  const last = own.reduce<EmojiUsed | undefined>((a, b) => (a === undefined || b.at > a.at ? b : a), undefined);
  if (last === undefined) return [];
  const often = own.filter((e) => e !== last).sort((a, b) => weight(b, now) - weight(a, now));
  return [last, ...often].slice(0, limit).map((e) => e.k);
}

/** A stored history, checked on the way in: anything malformed is dropped. */
export function readEmojiHistory(raw: unknown): EmojiHistory {
  if (!Array.isArray(raw)) return [];
  const out: EmojiUsed[] = [];
  for (const x of raw as readonly unknown[]) {
    if (out.length >= MAX_EMOJI_HISTORY) break;
    if (typeof x !== "object" || x === null) continue;
    const { k, s, at } = x as Record<string, unknown>;
    if (typeof k !== "string" || k === "" || k.length > 32 || typeof s !== "number" || !(s > 0) || s > MAX_SCORE || typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || out.some((e) => e.k === k)) continue;
    out.push({ k, s, at });
  }
  return out;
}

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

/** A message of one to three emoji and nothing else: shown larger, without a bubble. "©" or "1" on their own are text. */
export function emojiOnly(text: string): boolean {
  if (typeof Intl.Segmenter !== "function" || text.length > 64) return false;
  const parts = Array.from(new Intl.Segmenter().segment(text.trim()), (s) => s.segment).filter((p) => p.trim() !== "");
  return parts.length >= 1 && parts.length <= 3 && parts.every((p) => EMOJI.test(p) && /\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(p) && !/\p{L}/u.test(p));
}

/** The first emoji in what was typed, whole (a flag or a family is one), or null. */
export function firstEmoji(text: string): string | null {
  const parts = typeof Intl.Segmenter === "function" ? Array.from(new Intl.Segmenter().segment(text), (s) => s.segment) : Array.from(text);
  return parts.find((p) => EMOJI.test(p)) ?? null;
}
