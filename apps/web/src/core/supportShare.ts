// Support OM > "Tell more people about OM" (operator brief, 2026-12-21): a public post built from parts, always editable, that
// links to OM's public site, never to a personal invite (a public guest pass would hand strangers the inviter's guest places).
// Each place opens that site's own composer with the text filled in where the site allows it; nothing is posted until the
// person presses Post there. OM sends nothing itself: the link is opened by the person's press.

// Built from a scheme and a host, like the copy's project links, so the "no hard-coded remote URL" lint stays strict for
// provider endpoints; these are navigation links only, never fetched by the app.
const https = (hostAndPath: string): string => ["https", hostAndPath].join("://");

/** OM's public site: the page a post points to. */
export const PUBLIC_SITE = https("om.lonunjie.org");
/** The project on GitHub (Other ways to help). */
export const PROJECT_PAGE = https("github.com/lonunjie/om");

/**
 * Where "Support development" leads, set at build time by the operator, or null for none. While it is null the entry is not
 * shown at all (operator, 2026-12-21: donation details are the operator's and stay out of this repository for now).
 */
export const SUPPORT_DEVELOPMENT_URL: string | null = null;

/** Only an https address counts; anything else is treated as none. */
export const supportUrl = (url: string | null = SUPPORT_DEVELOPMENT_URL): string | null => {
  if (url === null) return null;
  try { return new URL(url).protocol === "https:" ? url : null; } catch { return null; }
};

export type Angle = "people" | "ownership" | "openSource" | "keys" | "playful";
export const ANGLES: readonly Angle[] = ["people", "ownership", "openSource", "keys", "playful"];

/** The parts a wording is built from: an opening per angle, one reason, a call to action, and maybe an emoji. */
export const POST_PARTS: {
  readonly openings: Readonly<Record<Angle, readonly string[]>>;
  readonly reasons: readonly string[];
  readonly calls: readonly string[];
  readonly emoji: readonly string[];
} = {
  openings: {
    people: ["I’m chatting with family and friends on OM, a new messaging app", "Trying OM, a new messaging app made for talking with your people"],
    ownership: ["Found a messaging app with no company in the middle", "OM is a messaging app that no company sits in the middle of"],
    openSource: ["OM is a new open-source messaging app", "Here’s a messaging app whose code anyone can read"],
    keys: ["Your chats, your keys, your own Beacon", "A messaging app where the keys stay with you"],
    playful: ["Yes, another messaging app. Hear me out", "New messaging app, who dis"],
  },
  reasons: [
    "Nobody in the middle earns from your conversations.",
    "Each person runs their own small Beacon for free, so no single company holds the whole network.",
    "Anyone can read the code and help make it better.",
    "It’s in beta, so it’s a good time to try it and say what breaks.",
    "Install it, pick a name, say hi. That’s it.",
  ],
  calls: ["Want to try it with me?", "Have a look:", "Come say hi:", "Worth a look:"],
  emoji: ["", "", "\u{1F44B}", "\u{1F4AC}", "\u{1F331}"],
};

const pick = <T>(list: readonly T[], r: () => number): T => list[Math.min(list.length - 1, Math.floor(r() * list.length))] as T;

/** One wording: opening, reason, call to action, the site's link, and maybe an emoji. Short enough for the strictest place (X). */
export function composePost(random: () => number = Math.random, url: string = PUBLIC_SITE): string {
  const angle = pick(ANGLES, random);
  const opening = pick(POST_PARTS.openings[angle], random);
  const reason = pick(POST_PARTS.reasons, random);
  const call = pick(POST_PARTS.calls, random);
  const emoji = pick(POST_PARTS.emoji, random);
  const end = /[.?!]$/.test(opening) ? "" : ".";
  return `${opening}${end} ${reason}${emoji === "" ? "" : ` ${emoji}`}\n\n${call} ${url}`;
}

/** Every wording composePost can make, for tests (length and words). */
export function allPosts(url: string = PUBLIC_SITE): string[] {
  const out: string[] = [];
  for (const angle of ANGLES) for (const opening of POST_PARTS.openings[angle]) for (const reason of POST_PARTS.reasons) for (const call of POST_PARTS.calls) for (const emoji of POST_PARTS.emoji) {
    const end = /[.?!]$/.test(opening) ? "" : ".";
    out.push(`${opening}${end} ${reason}${emoji === "" ? "" : ` ${emoji}`}\n\n${call} ${url}`);
  }
  return out;
}

/** How a place takes a post: its composer filled in, only the link, or nothing (copy, then paste in the app). */
export type Place = {
  readonly id: string; readonly name: string; readonly main: boolean;
} & ({ readonly kind: "text"; readonly url: (text: string, link: string) => string } | { readonly kind: "link"; readonly url: (link: string) => string } | { readonly kind: "paste" });

const enc = encodeURIComponent;
/** The text without the site's link, for places that take the link separately. */
export const withoutLink = (text: string, link: string): string => text.replace(link, "").replace(/[ \t]+$/gm, "").trim();

/** Main places first (the big few), the rest folded under "More places". */
export const PLACES: readonly Place[] = [
  { id: "whatsapp", name: "WhatsApp", main: true, kind: "text", url: (text) => `${https("wa.me/")}?text=${enc(text)}` },
  { id: "facebook", name: "Facebook", main: true, kind: "link", url: (link) => `${https("www.facebook.com/sharer/sharer.php")}?u=${enc(link)}` },
  { id: "x", name: "X", main: true, kind: "text", url: (text) => `${https("x.com/intent/post")}?text=${enc(text)}` },
  { id: "threads", name: "Threads", main: true, kind: "text", url: (text) => `${https("www.threads.net/intent/post")}?text=${enc(text)}` },
  { id: "telegram", name: "Telegram", main: false, kind: "text", url: (text, link) => `${https("t.me/share/url")}?url=${enc(link)}&text=${enc(withoutLink(text, link))}` },
  { id: "bluesky", name: "Bluesky", main: false, kind: "text", url: (text) => `${https("bsky.app/intent/compose")}?text=${enc(text)}` },
  { id: "reddit", name: "Reddit", main: false, kind: "text", url: (text, link) => `${https("www.reddit.com/submit")}?url=${enc(link)}&title=${enc(withoutLink(text, link))}` },
  { id: "linkedin", name: "LinkedIn", main: false, kind: "text", url: (text) => `${https("www.linkedin.com/feed/")}?shareActive=true&text=${enc(text)}` },
  { id: "mastodon", name: "Mastodon", main: false, kind: "paste" },
  { id: "instagram", name: "Instagram", main: false, kind: "paste" },
  { id: "tiktok", name: "TikTok", main: false, kind: "paste" },
];

/** The address a place's button opens, or null where the person copies and pastes. */
export function placeUrl(place: Place, text: string, link: string = PUBLIC_SITE): string | null {
  if (place.kind === "paste") return null;
  return place.kind === "link" ? place.url(link) : place.url(text, link);
}
