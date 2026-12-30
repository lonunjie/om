// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { toBase64Url } from "./bytes";
import { PUBLICATION_PAGE_MAX_BYTES, decodePublicationPage, encodePublicationPage, parsePublicationPath, publicationPagePath, publicationPath } from "./publication";

describe("publication pages and paths (om.publication.mirror.v1)", () => {
  it("a page is its entries one after another, so appending only extends it", () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array(300).fill(7);
    const one = encodePublicationPage([a]);
    const two = encodePublicationPage([a, b]);
    expect(Array.from(two.subarray(0, one.length))).toEqual(Array.from(one));
    expect(decodePublicationPage(two)).toEqual([a, b]);
    expect(decodePublicationPage(new Uint8Array(0))).toEqual([]);
  });

  it("refuses what is not a page: a cut entry, another type, a long-form length, too large", () => {
    for (const bad of [[0x43, 1, 2], [0x01], [0x58, 0x01, 0x05], [0x5f]]) expect(() => decodePublicationPage(new Uint8Array(bad))).toThrow();
    expect(() => encodePublicationPage([new Uint8Array(PUBLICATION_PAGE_MAX_BYTES - 2)])).toThrow();
    expect(encodePublicationPage([new Uint8Array(PUBLICATION_PAGE_MAX_BYTES - 3)]).length).toBe(PUBLICATION_PAGE_MAX_BYTES);
  });

  it("one path per address", () => {
    const id = new Uint8Array(32).fill(1);
    const key = new Uint8Array(32).fill(2);
    expect(parsePublicationPath(publicationPath(id))).toEqual({ id });
    expect(parsePublicationPath(publicationPagePath(id, "control", 0))).toEqual({ id, log: "control", page: 0 });
    expect(parsePublicationPath(publicationPagePath(id, key, 12))).toEqual({ id, log: toBase64Url(key), page: 12 });
    expect(parsePublicationPath(`${publicationPath(id)}/${toBase64Url(key)}`)).toEqual({ id, log: toBase64Url(key) });
    for (const bad of [`${publicationPath(id)}/control/01`, `${publicationPath(id)}/posts/0`, `${publicationPath(id)}/control`, `${publicationPath(id)}/posts`, "/v1/publications/abc", `${publicationPath(id)}/control/1000000`]) {
      expect(parsePublicationPath(bad)).toBeUndefined();
    }
  });
});
