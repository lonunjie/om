// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import {
  formatRecoveryKey,
  parseRecoveryKey,
  RECOVERY_KEY_CHARACTERS,
} from "./recoveryKey";

const bytesHex = (bytes: readonly number[]) =>
  bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

describe("archive recovery key text", () => {
  it("is RFC 4648 base32 in 13 groups of 4 and reads back to the same 32 bytes", () => {
    const key = bytesHex(
      Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff),
    );
    const shown = formatRecoveryKey(key);
    expect(shown).not.toBeNull();
    const groups = shown?.split(" ") ?? [];
    expect(groups).toHaveLength(13);
    expect(groups.every((g) => /^[A-Z2-7]{4}$/.test(g))).toBe(true);
    expect(groups.join("")).toHaveLength(RECOVERY_KEY_CHARACTERS);
    expect(parseRecoveryKey(shown ?? "")).toBe(key);
    // Every byte value survives at every position.
    for (let b = 0; b < 256; b += 1) {
      const k = bytesHex(
        Array.from({ length: 32 }, (_, i) => (b + i * 101) & 0xff),
      );
      expect(parseRecoveryKey(formatRecoveryKey(k) ?? "")).toBe(k);
    }
    expect(formatRecoveryKey("00".repeat(31) + "ff")).toBe(
      "AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AD7Q",
    );
  });

  it("ignores case, spaces, hyphens and line breaks when typed, and refuses anything else", () => {
    const key = "5a".repeat(32);
    const shown = formatRecoveryKey(key) ?? "";
    expect(parseRecoveryKey(shown.toLowerCase())).toBe(key);
    expect(parseRecoveryKey(shown.replaceAll(" ", "-"))).toBe(key);
    expect(parseRecoveryKey(` ${shown.replaceAll(" ", "\n")} `)).toBe(key);
    expect(parseRecoveryKey(shown.slice(0, -1))).toBeNull();
    expect(parseRecoveryKey(`${shown}A`)).toBeNull();
    expect(parseRecoveryKey(shown.replace(/^./, "1"))).toBeNull();
    expect(parseRecoveryKey(shown.replace(/^./, "0"))).toBeNull();
    expect(parseRecoveryKey("")).toBeNull();
    // The last character carries one bit; the other spellings of it are refused.
    const last = shown.at(-1) ?? "";
    const other = last === "A" ? "B" : "R";
    expect(parseRecoveryKey(shown.slice(0, -1) + other)).toBeNull();
    expect(formatRecoveryKey("5a".repeat(31))).toBeNull();
    expect(formatRecoveryKey("zz".repeat(32))).toBeNull();
  });
});
