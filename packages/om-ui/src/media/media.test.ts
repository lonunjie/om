// SPDX-License-Identifier: MPL-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePicture } from "./decode";
import { hevcCodec, looksLikeHeic, parseHeif } from "./heif";
import { photoForSending, stillPictureKind } from "./sendPhoto";

const u = (value: number, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Math.floor(value / 256 ** (bytes - 1 - i)) % 256);
const text = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const box = (type: string, ...body: number[][]): number[] => { const b = body.flat(); return [...u(b.length + 8, 4), ...text(type), ...b]; };
const full = (type: string, version: number, flags: number, ...body: number[][]): number[] => box(type, [version], u(flags, 3), ...body);

/** Version 1 configuration record: Main profile, compatibility 0x60000000, level 93, constraint byte B0. */
const HVCC = [1, 1, 0x60, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 93, 0xf0, 0, 0xfc, 0xfd, 0xf8, 0xf8, 0, 0, 0x0f, 0];
const ftyp = box("ftyp", text("heic"), u(0, 4), text("mif1"), text("heic"));

/** A 2 by 2 grid of 64 pixel tiles, 100 by 90, turned a quarter: the shape an iPhone or a recent Android camera writes. */
function gridPicture(): Uint8Array {
  const tiles = [[1, 1, 1], [2, 2], [3, 3, 3], [4]];
  const grid = [0, 0, 1, 1, ...u(100, 2), ...u(90, 2)];
  const meta = (mdatAt: number): number[] => {
    let at = mdatAt;
    const places = [grid, ...tiles].map((d) => { const here = { at, length: d.length }; at += d.length; return here; });
    return full("meta", 0, 0,
      full("pitm", 0, 0, u(1, 2)),
      full("iinf", 0, 0, u(5, 2), ...[1, 2, 3, 4, 5].map((id) => full("infe", 2, 0, u(id, 2), u(0, 2), text(id === 1 ? "grid" : "hvc1"), [0]))),
      full("iref", 0, 0, box("dimg", u(1, 2), u(4, 2), u(2, 2), u(3, 2), u(4, 2), u(5, 2))),
      box("iprp",
        box("ipco", box("hvcC", HVCC), full("ispe", 0, 0, u(64, 4), u(64, 4)), full("ispe", 0, 0, u(100, 4), u(90, 4)), box("irot", [3])),
        full("ipma", 0, 0, u(5, 4), u(1, 2), [2, 0x83, 0x84], ...[2, 3, 4, 5].map((id) => [...u(id, 2), 2, 0x81, 0x82]))),
      full("iloc", 0, 0, [0x44, 0x00], u(5, 2), ...places.map((p, i) => [...u(i + 1, 2), ...u(0, 2), ...u(1, 2), ...u(p.at, 4), ...u(p.length, 4)])),
    );
  };
  const length = meta(0).length;
  return Uint8Array.from([...ftyp, ...meta(ftyp.length + length + 8), ...box("mdat", grid, ...tiles)]);
}

describe("HEIC pictures read on the device (ADR-0406)", () => {
  it("finds the tiles, their order, the size and the turn in a grid picture", () => {
    const p = parseHeif(gridPicture());
    expect([p.columns, p.rows, p.width, p.height, p.tileWidth, p.tileHeight]).toEqual([2, 2, 100, 90, 64, 64]);
    expect(p.tiles.map((t) => Array.from(t.data))).toEqual([[1, 1, 1], [2, 2], [3, 3, 3], [4]]);
    expect(p.transforms).toEqual([{ kind: "turn", quarters: 3 }]);
    expect(p.codec).toBe("hvc1.1.6.L93.B0");
  });

  it("refuses a cut-off file instead of reading past it", () => {
    const whole = gridPicture();
    for (const n of [4, 20, 60, 200, whole.length - 3]) expect(() => parseHeif(whole.subarray(0, n))).toThrow();
    expect(() => hevcCodec(Uint8Array.of(1, 2, 3))).toThrow();
  });

  it("knows HEIC from AVIF, which shares the container", () => {
    expect(looksLikeHeic(Uint8Array.from(ftyp))).toBe(true);
    expect(looksLikeHeic(Uint8Array.from(box("ftyp", text("avif"), u(0, 4), text("mif1"), text("avif"))))).toBe(false);
    expect(looksLikeHeic(Uint8Array.from(text("not a picture at all")))).toBe(false);
  });
});

describe("pictures opened and made ready to send (ADR-0406)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const bytes = (...head: number[]): Uint8Array => Uint8Array.from([...head, ...new Array<number>(32).fill(0)]);

  it("says a HEIC photo cannot be opened where there is no decoder, and anything else is not a picture", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("cannot")));
    expect(await decodePicture(new Blob([gridPicture() as Uint8Array<ArrayBuffer>]))).toBe("heic_unsupported");
    expect(await decodePicture(new Blob(["hello"]))).toBe("not_a_picture");
    expect(await photoForSending("IMG_1.HEIC", gridPicture())).toBe("heic_unsupported");
  });

  it("reads the kind from the bytes and never redraws a moving picture", () => {
    expect(stillPictureKind(bytes(0xff, 0xd8, 0xff))).toBe("jpeg");
    expect(stillPictureKind(bytes(...text("GIF89a")))).toBeNull();
    expect(stillPictureKind(bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8X"), 0, 0, 0, 0, 2))).toBeNull();
    expect(stillPictureKind(bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8 ")))).toBe("webp");
    expect(stillPictureKind(bytes(0x89, ...text("PNG"), 13, 10, 26, 10, 0, 0, 0, 8, ...text("acTL")))).toBeNull();
    expect(stillPictureKind(bytes(...text("%PDF-1.7")))).toBeNull();
  });

  it("leaves a small PNG as it is and sends a small camera photo redrawn, without its hidden details", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 800, height: 600, close: () => undefined }));
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }), toBlob: (done: (b: Blob) => void, type: string) => { done(new Blob(["small"], { type })); } };
    vi.stubGlobal("document", { createElement: () => canvas });
    expect(await photoForSending("screen.png", bytes(0x89, ...text("PNG")))).toBe("as_is");
    const out = await photoForSending("IMG_2.JPG", bytes(0xff, 0xd8, 0xff));
    expect(out).toMatchObject({ name: "IMG_2.webp", mediaType: "image/webp" });
  });
});
