// SPDX-License-Identifier: MPL-2.0
/**
 * HEIC pictures where the browser cannot draw them itself (Chrome on Android and desktop). OM reads only the HEIF box
 * structure here and hands the coded picture to the device's own HEVC decoder (WebCodecs), so no codec is bundled
 * (ADR-0406). Every read is bounds-checked; anything unexpected throws and the caller says the photo cannot be opened.
 */

export interface HeifTile { readonly data: Uint8Array }
export interface HeifPicture {
  /** The decoder configuration record (`hvcC`), passed to the decoder as is. */
  readonly description: Uint8Array;
  readonly codec: string;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly columns: number;
  readonly rows: number;
  /** The picture's size before rotation; tiles hang over the right and bottom edges. */
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly HeifTile[];
  /** Turns and mirrors, in the order to apply them. A turn is counter-clockwise, in quarter turns. */
  readonly transforms: readonly ({ readonly kind: "turn"; readonly quarters: number } | { readonly kind: "mirror"; readonly axis: 0 | 1 })[];
}

const MAX_TILES = 1024;
const MAX_SIDE = 30_000;

const fail = (): never => { throw new Error("unsupported picture"); };

class Reader {
  constructor(readonly b: Uint8Array, public at = 0, readonly end = b.length) {}
  private take(n: number): number {
    const start = this.at;
    if (n < 0 || start + n > this.end) fail();
    this.at = start + n;
    return start;
  }
  /** A big-endian unsigned number of 0 to 8 bytes (0 reads as zero), refused past what a number holds exactly. */
  uint(n: number): number {
    const start = this.take(n);
    let v = 0;
    for (let i = start; i < start + n; i++) v = v * 256 + (this.b[i] ?? 0);
    return Number.isSafeInteger(v) ? v : fail();
  }
  text(n: number): string { const start = this.take(n); return String.fromCharCode(...this.b.subarray(start, start + n)); }
  bytes(n: number): Uint8Array { const start = this.take(n); return this.b.subarray(start, start + n); }
  skip(n: number): void { this.take(n); }
  get left(): number { return this.end - this.at; }
  /** The boxes from here to the end. */
  *boxes(): Generator<{ readonly type: string; readonly body: Reader }> {
    while (this.left >= 8) {
      const start = this.at;
      let size = this.uint(4);
      const type = this.text(4);
      if (size === 1) size = this.uint(8);
      else if (size === 0) size = this.end - start;
      const bodyAt = this.at;
      const next = start + size;
      if (size < bodyAt - start || next > this.end) fail();
      yield { type, body: new Reader(this.b, bodyAt, next) };
      this.at = next;
    }
  }
}

/** Whether the first bytes are a HEIF picture holding HEVC (HEIC). AVIF shares the container and is left to the browser. */
export function looksLikeHeic(head: Uint8Array): boolean {
  if (head.length < 12 || String.fromCharCode(...head.subarray(4, 8)) !== "ftyp") return false;
  const size = Math.min(head.length, new DataView(head.buffer, head.byteOffset, 4).getUint32(0));
  const brands: string[] = [];
  for (let i = 8; i + 4 <= size; i += 4) if (i !== 12) brands.push(String.fromCharCode(...head.subarray(i, i + 4)));
  if (brands.some((x) => ["heic", "heix", "heim", "heis", "hevc", "hevx"].includes(x))) return true;
  return brands.includes("mif1") && !brands.some((x) => x === "avif" || x === "avis");
}

interface Item { type: string; method: number; extents: readonly { readonly offset: number; readonly length: number }[] }
interface Property { readonly type: string; readonly body: Reader }

/** The codec string a decoder is asked for, from the configuration record (ISO/IEC 14496-15, annex E). */
export function hevcCodec(c: Uint8Array): string {
  if (c.length < 13 || c[0] !== 1) return fail();
  const b1 = c[1] ?? 0;
  let compat = ((c[2] ?? 0) * 0x1000000) + ((c[3] ?? 0) << 16) + ((c[4] ?? 0) << 8) + (c[5] ?? 0);
  let reversed = 0;
  for (let i = 0; i < 32; i++) { reversed = reversed * 2 + (compat % 2); compat = Math.floor(compat / 2); }
  const constraints = Array.from(c.subarray(6, 12));
  while (constraints.length > 0 && constraints[constraints.length - 1] === 0) constraints.pop();
  return [
    "hvc1", `${["", "A", "B", "C"][b1 >> 6] ?? ""}${String(b1 & 31)}`, reversed.toString(16).toUpperCase(),
    `${(b1 & 32) === 0 ? "L" : "H"}${String(c[12])}`, ...constraints.map((x) => x.toString(16).toUpperCase()),
  ].join(".");
}

export function parseHeif(file: Uint8Array): HeifPicture {
  let meta: Reader | undefined;
  for (const box of new Reader(file).boxes()) if (box.type === "meta") { meta = box.body; break; }
  if (meta === undefined) return fail();
  meta.skip(4);

  let primary = -1;
  let idat: Uint8Array | undefined;
  const items = new Map<number, Item>();
  const item = (id: number): Item => {
    let it = items.get(id);
    if (it === undefined) { if (items.size > 4 * MAX_TILES) fail(); it = { type: "", method: 0, extents: [] }; items.set(id, it); }
    return it;
  };
  const tilesOf = new Map<number, readonly number[]>();
  const properties: Property[] = [];
  const associated = new Map<number, readonly number[]>();

  for (const { type, body: r } of meta.boxes()) {
    if (type === "pitm") {
      const version = r.uint(1); r.skip(3);
      primary = r.uint(version === 0 ? 2 : 4);
    } else if (type === "iinf") {
      const version = r.uint(1); r.skip(3);
      r.skip(version === 0 ? 2 : 4);
      for (const e of r.boxes()) {
        if (e.type !== "infe") continue;
        const v = e.body.uint(1); e.body.skip(3);
        if (v < 2) continue;
        const id = e.body.uint(v === 2 ? 2 : 4);
        e.body.skip(2);
        item(id).type = e.body.text(4);
      }
    } else if (type === "iloc") {
      const version = r.uint(1); r.skip(3);
      const a = r.uint(1); const b = r.uint(1);
      const offsetSize = a >> 4; const lengthSize = a & 15; const baseSize = b >> 4; const indexSize = version === 0 ? 0 : b & 15;
      const count = r.uint(version < 2 ? 2 : 4);
      for (let i = 0; i < count; i++) {
        const id = r.uint(version < 2 ? 2 : 4);
        const method = version === 0 ? 0 : r.uint(2) & 15;
        r.skip(2);
        const base = r.uint(baseSize);
        const n = r.uint(2);
        const extents = [];
        for (let j = 0; j < n; j++) { r.skip(indexSize); extents.push({ offset: base + r.uint(offsetSize), length: r.uint(lengthSize) }); }
        const it = item(id);
        it.method = method;
        it.extents = extents;
      }
    } else if (type === "iref") {
      const version = r.uint(1); r.skip(3);
      const w = version === 0 ? 2 : 4;
      for (const e of r.boxes()) {
        if (e.type !== "dimg") continue;
        const from = e.body.uint(w);
        const n = e.body.uint(2);
        if (n > MAX_TILES) fail();
        tilesOf.set(from, Array.from({ length: n }, () => e.body.uint(w)));
      }
    } else if (type === "iprp") {
      for (const part of r.boxes()) {
        if (part.type === "ipco") for (const p of part.body.boxes()) properties.push(p);
        else if (part.type === "ipma") {
          const version = part.body.uint(1); const flags = part.body.uint(3);
          const count = part.body.uint(4);
          for (let i = 0; i < count; i++) {
            const id = part.body.uint(version < 1 ? 2 : 4);
            const n = part.body.uint(1);
            const list: number[] = [];
            for (let j = 0; j < n; j++) list.push((flags & 1) === 1 ? part.body.uint(2) & 0x7fff : part.body.uint(1) & 0x7f);
            associated.set(id, list);
          }
        }
      }
    } else if (type === "idat") {
      idat = r.bytes(r.left);
    }
  }

  const dataOf = (id: number): Uint8Array => {
    const it = items.get(id) ?? fail();
    const source = it.method === 0 ? file : it.method === 1 && idat !== undefined ? idat : fail();
    const parts = it.extents.map(({ offset, length }) => {
      const size = length === 0 ? source.length - offset : length;
      if (offset < 0 || size < 0 || offset + size > source.length) fail();
      return source.subarray(offset, offset + size);
    });
    if (parts.length === 1) return parts[0] ?? fail();
    const total = parts.reduce((n, p) => n + p.length, 0);
    if (total > file.length) fail();
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const propertiesOf = (id: number): readonly Property[] => (associated.get(id) ?? []).flatMap((i) => properties[i - 1] ?? []);
  const copy = (p: Property): Reader => new Reader(p.body.b, p.body.at, p.body.end);
  const sizeOf = (id: number): { readonly w: number; readonly h: number } => {
    const p = propertiesOf(id).find((x) => x.type === "ispe") ?? fail();
    const r = copy(p); r.skip(4);
    const w = r.uint(4); const h = r.uint(4);
    return w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE ? { w, h } : fail();
  };

  const main = items.get(primary) ?? fail();
  let tileIds: readonly number[];
  let columns = 1;
  let rows = 1;
  let out: { readonly w: number; readonly h: number };
  if (main.type === "grid") {
    const g = new Reader(dataOf(primary));
    g.skip(1);
    const flags = g.uint(1);
    rows = g.uint(1) + 1;
    columns = g.uint(1) + 1;
    const n = (flags & 1) === 1 ? 4 : 2;
    out = { w: g.uint(n), h: g.uint(n) };
    tileIds = tilesOf.get(primary) ?? fail();
    if (tileIds.length !== rows * columns || tileIds.length > MAX_TILES || out.w <= 0 || out.h <= 0 || out.w > MAX_SIDE || out.h > MAX_SIDE) fail();
  } else if (main.type === "hvc1") {
    tileIds = [primary];
    out = sizeOf(primary);
  } else return fail();

  const first = tileIds[0] ?? fail();
  const config = propertiesOf(first).find((x) => x.type === "hvcC") ?? fail();
  const description = copy(config).bytes(config.body.left);
  const tile = sizeOf(first);
  if (tileIds.some((id) => items.get(id)?.type !== "hvc1")) fail();

  const transforms: HeifPicture["transforms"][number][] = [];
  for (const p of propertiesOf(primary)) {
    if (p.type === "irot") transforms.push({ kind: "turn", quarters: copy(p).uint(1) & 3 });
    else if (p.type === "imir") transforms.push({ kind: "mirror", axis: (copy(p).uint(1) & 1) === 1 ? 1 : 0 });
  }
  return {
    description, codec: hevcCodec(description), tileWidth: tile.w, tileHeight: tile.h, columns, rows, width: out.w, height: out.h,
    tiles: tileIds.map((id) => ({ data: dataOf(id) })), transforms,
  };
}

/** The platform decoder's parts OM uses; named so that a browser without WebCodecs is simply "cannot". */
interface Frame { readonly timestamp: number; close(): void }
interface Decoder { configure(c: object): void; decode(chunk: unknown): void; flush(): Promise<void>; close(): void }
interface DecoderCtor {
  new (init: { output: (f: Frame) => void; error: (e: unknown) => void }): Decoder;
  isConfigSupported(c: object): Promise<{ readonly supported?: boolean }>;
}

const canvasOf = (w: number, h: number): { readonly canvas: HTMLCanvasElement; readonly g: CanvasRenderingContext2D } => {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (g === null) return fail();
  return { canvas, g };
};

/**
 * The HEIC picture drawn by the device's HEVC decoder, no larger than `maxSide`, turned the way the camera meant.
 * `undefined` when this browser or device has no decoder for it; throws on a damaged file.
 */
export async function decodeHeic(file: Uint8Array, maxSide: number): Promise<HTMLCanvasElement | undefined> {
  const scope = globalThis as unknown as { VideoDecoder?: DecoderCtor; EncodedVideoChunk?: new (init: object) => unknown };
  const { VideoDecoder, EncodedVideoChunk } = scope;
  if (VideoDecoder === undefined || EncodedVideoChunk === undefined) return undefined;
  const picture = parseHeif(file);
  const config = { codec: picture.codec, description: picture.description, codedWidth: picture.tileWidth, codedHeight: picture.tileHeight };
  if ((await VideoDecoder.isConfigSupported(config)).supported !== true) return undefined;

  const scale = Math.min(1, maxSide / Math.max(picture.width, picture.height));
  const width = Math.max(1, Math.round(picture.width * scale));
  const height = Math.max(1, Math.round(picture.height * scale));
  const flat = canvasOf(width, height);
  let drawn = 0;
  let broken: unknown;
  const decoder = new VideoDecoder({
    output: (frame) => {
      const col = frame.timestamp % picture.columns;
      const row = Math.floor(frame.timestamp / picture.columns);
      try {
        // Rounded outwards so that scaled tiles leave no seam.
        flat.g.drawImage(frame as unknown as CanvasImageSource, Math.floor(col * picture.tileWidth * scale), Math.floor(row * picture.tileHeight * scale), Math.ceil(picture.tileWidth * scale), Math.ceil(picture.tileHeight * scale));
        drawn++;
      } catch (e) { broken = e; } finally { frame.close(); }
    },
    error: (e) => { broken = e; },
  });
  try {
    decoder.configure(config);
    picture.tiles.forEach((t, i) => { decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: i, data: t.data })); });
    await decoder.flush();
  } finally {
    try { decoder.close(); } catch { /* already closed by its own error */ }
  }
  if (broken !== undefined || drawn !== picture.tiles.length) return fail();

  let current = flat.canvas;
  for (const t of picture.transforms) {
    if (t.kind === "turn" && t.quarters === 0) continue;
    const sideways = t.kind === "turn" && t.quarters % 2 === 1;
    const next = canvasOf(sideways ? current.height : current.width, sideways ? current.width : current.height);
    next.g.translate(next.canvas.width / 2, next.canvas.height / 2);
    if (t.kind === "turn") next.g.rotate((-t.quarters * Math.PI) / 2);
    else next.g.scale(t.axis === 0 ? 1 : -1, t.axis === 0 ? -1 : 1);
    next.g.drawImage(current, -current.width / 2, -current.height / 2);
    current = next.canvas;
  }
  return current;
}
