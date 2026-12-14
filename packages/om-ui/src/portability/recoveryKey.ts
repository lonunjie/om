// SPDX-License-Identifier: MPL-2.0
/**
 * The text form of an archive recovery key (ADR-0333): the 32 raw bytes as RFC 4648 base32 without padding, 52
 * characters shown in 13 groups of 4. Entry ignores case, spaces, hyphens and line breaks. There is no checksum: the
 * archive itself names the key it expects, so a mistyped key reads as one that doesn't open this archive.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const KEY_BYTES = 32;
/** 256 bits in 5-bit characters. */
export const RECOVERY_KEY_CHARACTERS = 52;

/** Formats a 32-byte key given as 64 hex digits; returns null for anything else. */
export function formatRecoveryKey(hex: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < hex.length; i += 2) {
    value = (value << 8) | Number.parseInt(hex.slice(i, i + 2), 16);
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  out += ALPHABET.charAt((value << (5 - bits)) & 31);
  return out.replace(/.{4}(?=.)/g, "$& ");
}

/** The key as 64 lower-case hex digits, or null when the text is not a well-formed recovery key. */
export function parseRecoveryKey(text: string): string | null {
  const compact = text.replace(/[\s-]/g, "").toUpperCase();
  if (compact.length !== RECOVERY_KEY_CHARACTERS) return null;
  let bits = 0;
  let value = 0;
  let hex = "";
  for (const char of compact) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      hex += ((value >>> (bits - 8)) & 255).toString(16).padStart(2, "0");
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  // The last character carries one bit of the key; the other four must be zero, so each key has one spelling.
  if (value !== 0 || hex.length !== KEY_BYTES * 2) return null;
  return hex;
}
