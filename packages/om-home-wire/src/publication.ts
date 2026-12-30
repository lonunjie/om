// SPDX-License-Identifier: MPL-2.0
// The publication mirror (feature om.publication.mirror.v1, ADR-0365, home-api.md section 9): the paths and the page format of
// a channel's append-only logs. A page is a CBOR sequence (RFC 8742) of byte strings, one per log entry, so appending an entry
// only ever extends the page's bytes. The Home treats a page as opaque; only clients read entries out of it.
import { toBase64Url, fromBase64Url, concat } from "./bytes";
import { CborError, decode, encode } from "./cbor";

export const PUBLICATION_FEATURE = "om.publication.mirror.v1";
export const PUBLICATIONS_PATH = "/v1/publications";
export const PUBLICATION_PAGE_TYPE = "application/cbor-seq";
export const PUBLICATION_ID_BYTES = 32;
export const PUBLICATION_CAP_BYTES = 32;
export const PUBLICATION_PAGE_MAX_BYTES = 64 * 1024;
/** Largest page number a path can name. */
export const PUBLICATION_PAGE_MAX_INDEX = 999_999;

/** `"control"`, or the 32-byte key reference (SHA-256 of the segment's public key) of one `posts` log. */
export type PublicationLog = "control" | Uint8Array;
export interface PublicationPageRef { readonly id: Uint8Array; readonly log: string; readonly page: number }

function segment(b: Uint8Array): string {
  if (b.length !== 32) throw new CborError("expected 32 bytes");
  return toBase64Url(b);
}

/** The whole publication (delete). */
export const publicationPath = (id: Uint8Array): string => `${PUBLICATIONS_PATH}/${segment(id)}`;

export function publicationPagePath(id: Uint8Array, log: PublicationLog, page: number): string {
  if (!Number.isSafeInteger(page) || page < 0 || page > PUBLICATION_PAGE_MAX_INDEX) throw new CborError("page out of range");
  return `${publicationPath(id)}/${log === "control" ? log : segment(log)}/${String(page)}`;
}

/** base64url, no padding, exactly 32 bytes in canonical form (one path per value). */
function bytes32(s: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(s)) return undefined;
  const b = fromBase64Url(s);
  return b.length === 32 && toBase64Url(b) === s ? b : undefined;
}

export function parsePublicationPath(path: string): { readonly id: Uint8Array; readonly log?: string } | PublicationPageRef | undefined {
  const m = /^\/v1\/publications\/([^/]+)(?:\/([^/]+)(?:\/(0|[1-9]\d{0,5}))?)?$/.exec(path);
  const id = bytes32(m?.[1] ?? "");
  if (!m || !id) return undefined;
  const log = m[2];
  if (log === undefined) return { id };
  // A whole log (not `control`) is addressed to be removed: a photo of a post that was taken back.
  if (m[3] === undefined) return bytes32(log) !== undefined ? { id, log } : undefined;
  return log === "control" || bytes32(log) !== undefined ? { id, log, page: Number(m[3]) } : undefined;
}

export const publicationLogPath = (id: Uint8Array, log: Uint8Array): string => `${publicationPath(id)}/${segment(log)}`;

/** One entry as it sits in a page. Throws when it cannot fit in a page of its own. */
export function encodePublicationEntry(entry: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = encode(entry);
  if (out.length > PUBLICATION_PAGE_MAX_BYTES) throw new CborError("entry too large for a page");
  return out;
}

export const encodePublicationPage = (entries: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const page = concat(...entries.map(encodePublicationEntry));
  if (page.length > PUBLICATION_PAGE_MAX_BYTES) throw new CborError("page too large");
  return page;
};

/** The entries of a page, in order. Throws `CborError` on anything but a sequence of canonical byte strings. */
export function decodePublicationPage(page: Uint8Array): Uint8Array[] {
  if (page.length > PUBLICATION_PAGE_MAX_BYTES) throw new CborError("page too large");
  const out: Uint8Array[] = [];
  let at = 0;
  while (at < page.length) {
    const first = page[at] ?? 0;
    const info = first & 31;
    const width = info < 24 ? 0 : info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : -1;
    if (first >> 5 !== 2 || width < 0 || at + 1 + width > page.length) throw new CborError("not a byte string");
    let length = width === 0 ? info : 0;
    for (let i = 1; i <= width; i++) length = length * 256 + (page[at + i] ?? 0);
    const end = at + 1 + width + length;
    if (end > page.length) throw new CborError("truncated");
    out.push(decode(page.subarray(at, end)) as Uint8Array); // `decode` refuses a non-shortest length
    at = end;
  }
  return out;
}

// Followers (ADR-0365 amendment 2026-12-30). A follower's device keeps an entry under an id it made for this channel alone, so the
// owner can see about how many follow; the entry may carry a name sealed to the owner. The Home cannot read it.
export const FOLLOWERS_SEGMENT = "followers";
export const FOLLOWER_ID_BYTES = 32;
/** A sealed name (encapsulation, padded name and tag) is under this. */
export const FOLLOWER_SEALED_MAX_BYTES = 2048;

export const followersPath = (id: Uint8Array): string => `${publicationPath(id)}/${FOLLOWERS_SEGMENT}`;
export const followerPath = (id: Uint8Array, follower: Uint8Array): string => `${followersPath(id)}/${segment(follower)}`;

export function parseFollowerPath(path: string): { readonly id: Uint8Array; readonly follower?: Uint8Array } | undefined {
  const m = /^\/v1\/publications\/([^/]+)\/followers(?:\/([^/]+))?$/.exec(path);
  const id = bytes32(m?.[1] ?? "");
  if (!m || !id) return undefined;
  if (m[2] === undefined) return { id };
  const follower = bytes32(m[2]);
  return follower === undefined ? undefined : { id, follower };
}
