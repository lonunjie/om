// Invitation-link grammar. Parsing never fetches or resolves anything.
//
// Core's canonical form is `om:invite/<token>`. People share a web form, `https://<host>/#invite/<token>`, because a phone
// camera or a chat app can open it: the token sits in the fragment, so it is never sent to any server. Both forms carry the
// same token, and a pasted message that merely contains a link works too (people paste whatever they were sent).
export const INVITE_LINK_MAX_LENGTH = 512;
/** Longest pasted text searched for a link; anything bigger is not a chat message about an invitation. */
export const INVITE_TEXT_MAX_LENGTH = 2000;

// invite id, intro key digest and the introduction services the invite names (`intro_services[]`): 480 characters is 360 bytes.
const TOKEN = "[A-Za-z0-9_-]{16,480}";
// The `om:` form must start the text or follow a space or an opening quote/bracket: not a path inside some other address.
const CANONICAL = new RegExp(`(?<=^|[\\s"'(<])om:invite/(${TOKEN})(?![A-Za-z0-9_-])`);
const WEB = new RegExp(`https?://[A-Za-z0-9.-]+(?::\\d{1,5})?/?#invite/(${TOKEN})(?![A-Za-z0-9_-])`);
// A web link may also carry a guest pass and the inviter’s first name after the token (ADR-0354): `#invite/<token>~<pass>~<name>`.
// Both are optional and neither is part of the token Core sees. The name is only a hint for the join screen; Core shows the real one.
const PASS = "[A-Za-z0-9_-]{32}";
const NAME = "[A-Za-z0-9_-]{0,200}";
const FRAGMENT = new RegExp(`^#/?invite/(${TOKEN})(?:~(${PASS})(?:~(${NAME}))?)?$`);

export type InviteLinkResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: "empty" | "too_long" | "malformed" };

/** Finds one invitation (`om:invite/<token>` or `https://<host>/#invite/<token>`) in what was pasted, scanned or opened. */
export function parseInviteLink(input: string): InviteLinkResult {
  const s = input.trim();
  if (s === "") return { ok: false, reason: "empty" };
  if (s.length > INVITE_TEXT_MAX_LENGTH) return { ok: false, reason: "too_long" };
  const m = CANONICAL.exec(s) ?? WEB.exec(s);
  if (m?.[1] !== undefined) return { ok: true, token: m[1] };
  // Something link-sized that is not an invitation is "malformed"; a long run of link characters is "too long" to be one.
  return { ok: false, reason: s.length > INVITE_LINK_MAX_LENGTH ? "too_long" : "malformed" };
}

/** The canonical form Core accepts, for a token. */
export function canonicalInviteLink(token: string): string {
  return `om:invite/${token}`;
}

/** What a web link carries beside the token (ADR-0354): a single-use guest pass for the inviter’s Beacon and the inviter’s name as a hint. */
export interface InviteExtras { readonly pass: string | null; readonly name: string | null }

const b64 = (s: string): string => {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string): string | null => {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch { return null; }
};

/** The link a person shares: `<origin>/#invite/<token>`, with a guest pass and the inviter’s name when given. Anything that is not an invitation link comes back unchanged. */
export function webInviteLink(link: string, origin: string, extras?: { readonly pass?: string | null; readonly name?: string | null }): string {
  const parsed = parseInviteLink(link);
  if (!parsed.ok) return link;
  const base = `${origin.replace(/\/+$/, "")}/#invite/${parsed.token}`;
  const pass = extras?.pass ?? null;
  if (pass === null || !new RegExp(`^${PASS}$`).test(pass)) return base;
  const name = (extras?.name ?? "").trim();
  const encoded = name === "" ? "" : b64(Array.from(name).slice(0, 40).join(""));
  return encoded.length <= 200 ? `${base}~${pass}${encoded === "" ? "" : `~${encoded}`}` : `${base}~${pass}`;
}

/** The token in a page address fragment (`#invite/<token>`), or null when the fragment is anything else. */
export function inviteTokenFromFragment(fragment: string): string | null {
  return FRAGMENT.exec(fragment)?.[1] ?? null;
}

/** The guest pass and name hint a page address fragment carries (both null when it carries none). */
export function inviteExtrasFromFragment(fragment: string): InviteExtras {
  const m = FRAGMENT.exec(fragment);
  const name = m?.[3] === undefined || m[3] === "" ? null : unb64(m[3]);
  return { pass: m?.[2] ?? null, name: name === null || name.trim() === "" ? null : Array.from(name.trim()).slice(0, 40).join("") };
}
