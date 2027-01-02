// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { clearPlainBackground } from "./stickerImage";

describe("clearPlainBackground", () => {
  it("clears the flat colour reached from the edge and keeps the same colour enclosed by the subject", () => {
    // 5 x 5 white, a red ring, white in the middle.
    const pixels = new Uint8ClampedArray(5 * 5 * 4).fill(255);
    for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) {
      if (x !== 2 || y !== 2) pixels.set([200, 0, 0, 255], (y * 5 + x) * 4);
    }
    clearPlainBackground(pixels, 5, 5);
    const alpha = (x: number, y: number) => pixels[(y * 5 + x) * 4 + 3];
    expect([alpha(0, 0), alpha(4, 2), alpha(1, 1), alpha(2, 2)]).toEqual([0, 0, 255, 255]);
  });
});
