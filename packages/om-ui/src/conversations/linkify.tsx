// Web addresses written in a message become links, on this device only and only to draw them: the message stays plain text,
// nothing is fetched and the link's words are the address itself, so what you read is where it goes (RICH_TEXT_AND_CONTENT_SECURITY
// "Links"). Only https with a host written in plain ASCII letters is linked; anything that could look like another place stays text.
import { Fragment, type ReactNode } from "react";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import "./conversations.css";

// Stops at spaces, quotes, angle brackets, and the invisible marks that reorder text.
const CANDIDATE = /https:\/\/[^\s<>"'`\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gi;
const PLAIN_AUTHORITY = /^[a-z0-9-]+(\.[a-z0-9-]+)+\.?(:\d{1,5})?$/i;
const MAX_URL = 2048;
const PAIRS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

/** Punctuation after an address belongs to the sentence; a closing bracket stays only if the address opened it. */
function trimmed(found: string): string {
  let url = found;
  for (;;) {
    const last = url.at(-1) ?? "";
    const open = PAIRS[last];
    if (".,;:!?*_~".includes(last) && last !== "") url = url.slice(0, -1);
    else if (open !== undefined && url.split(open).length < url.split(last).length) url = url.slice(0, -1);
    else return url;
  }
}

/** The address to open, or null when the written words must stay text. */
export function linkDestination(written: string): string | null {
  if (written.length > MAX_URL) return null;
  const authority = written.slice("https://".length).split(/[/?#\\]/, 1)[0] ?? "";
  if (!PLAIN_AUTHORITY.test(authority)) return null;
  try {
    const url = new URL(written);
    // What the browser would open must be the host as written (no number forms, no hidden rewriting).
    const host = (authority.split(":")[0] ?? "").toLowerCase();
    return url.protocol === "https:" && url.hostname === host ? url.href : null;
  } catch {
    return null;
  }
}

/** `text` with its web addresses as links that open outside OM; `opens` is what a screen reader hears after one. */
export function linked(text: string, opens: string): ReactNode {
  if (!/https:\/\//i.test(text)) return text;
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(CANDIDATE)) {
    const written = trimmed(match[0]);
    const to = linkDestination(written);
    if (to === null) continue;
    out.push(<Fragment key={at}>{text.slice(at, match.index)}</Fragment>);
    out.push(
      <a key={`a${String(match.index)}`} className="om-autolink" href={to} title={to} rel="noopener noreferrer" target="_blank" referrerPolicy="no-referrer">
        {written}<VisuallyHidden> {opens}</VisuallyHidden>
      </a>,
    );
    at = match.index + written.length;
  }
  if (out.length === 0) return text;
  out.push(<Fragment key="rest">{text.slice(at)}</Fragment>);
  return out;
}
