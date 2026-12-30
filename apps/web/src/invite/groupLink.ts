// SPDX-License-Identifier: MPL-2.0
// Group-link grammar (ADR-0373). Parsing never fetches or resolves anything.
//
// Core's canonical form is `om:group/<token>`. People share a web form, `https://<host>/#group/<token>`: the token sits in the
// fragment, so it is never sent to any server. Core reads the token itself; this only finds it.

// Three introduction services of the longest kind still fit (the Core limit is 2600 characters of text).
const TOKEN = "[A-Za-z0-9_-]{16,2600}";
const CANONICAL = new RegExp(`(?<=^|[\\s"'(<])om:group/(${TOKEN})(?![A-Za-z0-9_-])`);
const WEB = new RegExp(`https?://[A-Za-z0-9.-]+(?::\\d{1,5})?/?#group/(${TOKEN})(?![A-Za-z0-9_-])`);
/** A guest pass (ADR-0354), as the Beacon writes one. */
const PASS = "[A-Za-z0-9_-]{32}";
// After the token, `~pass.pass`: places on the sharer's own Beacon for people who have none yet (ADR-0451).
const FRAGMENT = new RegExp(`^#/?group/(${TOKEN})(?:~(${PASS}(?:\\.${PASS}){0,4}))?$`);
const TEXT_MAX = 4_000;

/** The canonical form of the group link in what was pasted, scanned or opened, or null when there is none. */
export function parseGroupLink(input: string): string | null {
  const s = input.trim();
  if (s.length > TEXT_MAX) return null;
  const token = (CANONICAL.exec(s) ?? WEB.exec(s))?.[1];
  return token === undefined ? null : `om:group/${token}`;
}

/** The link a person shares: `<origin>/#group/<token>`, with guest passes when given. Anything that is not a group link comes back unchanged. */
export function webGroupLink(link: string, origin: string, passes: readonly string[] = []): string {
  const parsed = parseGroupLink(link);
  if (parsed === null) return link;
  const good = passes.filter((p) => new RegExp(`^${PASS}$`).test(p)).slice(0, 5);
  return `${origin.replace(/\/+$/, "")}/#group/${parsed.slice("om:group/".length)}${good.length === 0 ? "" : `~${good.join(".")}`}`;
}

/** The guest passes a page address fragment carries after a group link; none for anything else. */
export function groupPassesFromFragment(fragment: string): readonly string[] {
  return FRAGMENT.exec(fragment)?.[2]?.split(".") ?? [];
}

/** The canonical link in a page address fragment (`#group/<token>`), or null when the fragment is anything else. */
export function groupLinkFromFragment(fragment: string): string | null {
  const token = FRAGMENT.exec(fragment)?.[1];
  return token === undefined ? null : `om:group/${token}`;
}
