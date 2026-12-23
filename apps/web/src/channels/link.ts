// SPDX-License-Identifier: MPL-2.0
// Channel links (ADR-0365 decision 4 and the amendment on link syntax). People share `https://<host>/#channel/<token>`; the canonical
// form is `om:channel/<token>`. Everything is in the fragment, which is never sent to the web server, as with invitations. The token is
// `<PublicationID>~<pin>~<Beacon address>`, each base64url. Parsing fetches and resolves nothing.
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

export function channelToken(a: ChannelAddress): string {
  return `${b64(fromHex(a.id))}~${b64(fromHex(a.pin))}~${b64(new TextEncoder().encode(a.beacon))}`;
}

/** The link a person shares, on the app's own origin. */
export function webChannelLink(a: ChannelAddress, origin: string): string {
  return `${origin.replace(/\/+$/, "")}/#channel/${channelToken(a)}`;
}

/** Finds one channel link in what was pasted, scanned or opened. */
export function parseChannelLink(input: string, opts: LinkOptions = {}): ChannelAddress | null {
  const s = input.trim();
  if (s.length > CHANNEL_TEXT_MAX_LENGTH) return null;
  const m = CANONICAL.exec(s) ?? WEB.exec(s);
  if (m === null) return null;
  const id = unb64(m[1] as string);
  const pin = unb64(m[2] as string);
  const address = unb64(m[3] as string);
  if (id?.length !== 32 || pin?.length !== 32 || address === null) return null;
  const url = checkProviderUrl(new TextDecoder().decode(address), opts);
  return url.ok ? { id: toHex(id), pin: toHex(pin), beacon: url.config.baseUrl } : null;
}

/** `om:channel/<token>` for a page address fragment (`#channel/<token>`), or null when the fragment is anything else. */
export function channelLinkFromFragment(fragment: string): string | null {
  const token = FRAGMENT.exec(fragment)?.[1];
  return token === undefined ? null : `om:channel/${token}`;
}
