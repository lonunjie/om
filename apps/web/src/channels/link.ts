// SPDX-License-Identifier: MPL-2.0
// Channel links (ADR-0365 decision 4 and the amendment on link syntax). People share `https://<host>/#channel/<token>`; the canonical
// form is `om:channel/<token>`. Everything is in the fragment, which is never sent to the web server, as with invitations. The token is
// `<PublicationID>~<pin>~<Beacon address>`, each base64url. Parsing fetches and resolves nothing.
// A request to post (ADR-0442) is `channel-poster/<PublicationID>~<key reference>~<the poster's Beacon address>`, in the same form.
import { checkProviderUrl } from "@om/provider-http";
import { fromHex, toHex } from "@om/core-wasm";

export const CHANNEL_TEXT_MAX_LENGTH = 2000;

export interface ChannelAddress {
  /** PublicationID, hex. */
  readonly id: string;
  /** The link pin, hex. */
  readonly pin: string;
  /** The Beacon that serves the logs, as `checkProviderUrl` writes it. */
  readonly beacon: string;
}

export interface LinkOptions { readonly allowLoopbackHttp?: boolean }

const b64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string): Uint8Array | null => {
  try {
    const out = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return b64(out) === s ? out : null; // one spelling per value
  } catch { return null; }
};

const PART = "[A-Za-z0-9_-]";
const TOKEN = `(${PART}{43})~(${PART}{43})~(${PART}{8,700})`;
const CANONICAL = new RegExp(`(?<=^|[\\s"'(<])om:channel/${TOKEN}(?!${PART})`);
const WEB = new RegExp(`https?://[A-Za-z0-9.-]+(?::\\d{1,5})?/?#channel/${TOKEN}(?!${PART})`);
const FRAGMENT = new RegExp(`^#/?channel/(${PART}{43}~${PART}{43}~${PART}{8,700})$`);

const POSTER_CANONICAL = new RegExp(`(?<=^|[\\s"'(<])om:channel-poster/${TOKEN}(?!${PART})`);
const POSTER_WEB = new RegExp(`https?://[A-Za-z0-9.-]+(?::\\d{1,5})?/?#channel-poster/${TOKEN}(?!${PART})`);
const POSTER_FRAGMENT = new RegExp(`^#/?channel-poster/(${PART}{43}~${PART}{43}~${PART}{8,700})$`);

/** Someone asking to post: their key for one channel and the Beacon their posts will be on. */
export interface PosterRequest {
  readonly id: string;
  readonly keyRef: string;
  readonly beacon: string;
}

export function channelToken(a: ChannelAddress): string {
  return `${b64(fromHex(a.id))}~${b64(fromHex(a.pin))}~${b64(new TextEncoder().encode(a.beacon))}`;
}

/** The link a person shares, on the app's own origin. */
export function webChannelLink(a: ChannelAddress, origin: string): string {
  return `${origin.replace(/\/+$/, "")}/#channel/${channelToken(a)}`;
}

/** Two 32-byte values and a Beacon address, from whichever of the two forms is in `input`. */
function parts(input: string, forms: readonly RegExp[], opts: LinkOptions): { a: string; b: string; beacon: string } | null {
  const s = input.trim();
  if (s.length > CHANNEL_TEXT_MAX_LENGTH) return null;
  const m = forms.map((f) => f.exec(s)).find((found) => found !== null);
  if (m === undefined) return null;
  const a = unb64(m[1] as string);
  const b = unb64(m[2] as string);
  const address = unb64(m[3] as string);
  if (a?.length !== 32 || b?.length !== 32 || address === null) return null;
  const url = checkProviderUrl(new TextDecoder().decode(address), opts);
  return url.ok ? { a: toHex(a), b: toHex(b), beacon: url.config.baseUrl } : null;
}

/** Finds one channel link in what was pasted, scanned or opened. */
export function parseChannelLink(input: string, opts: LinkOptions = {}): ChannelAddress | null {
  const p = parts(input, [CANONICAL, WEB], opts);
  return p === null ? null : { id: p.a, pin: p.b, beacon: p.beacon };
}

export function webPosterLink(r: PosterRequest, origin: string): string {
  return `${origin.replace(/\/+$/, "")}/#channel-poster/${channelToken({ id: r.id, pin: r.keyRef, beacon: r.beacon })}`;
}

export function parsePosterLink(input: string, opts: LinkOptions = {}): PosterRequest | null {
  const p = parts(input, [POSTER_CANONICAL, POSTER_WEB], opts);
  return p === null ? null : { id: p.a, keyRef: p.b, beacon: p.beacon };
}

/** The `om:` form of a channel link or request to post in a page address fragment, or null when the fragment is anything else. */
export function channelLinkFromFragment(fragment: string): string | null {
  const token = FRAGMENT.exec(fragment)?.[1];
  if (token !== undefined) return `om:channel/${token}`;
  const poster = POSTER_FRAGMENT.exec(fragment)?.[1];
  return poster === undefined ? null : `om:channel-poster/${poster}`;
}
