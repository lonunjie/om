/**
 * The sender's side of link previews on a device that fetches nothing (ADR-0320, ADR-0327). A card is offered only from what
 * this device already holds: the page title that came with a pasted link, or a title the person types. No URL is ever requested
 * to build it, by this device or by any OM service, so there is no fetcher to defend (PR-007's SSRF surface is absent here).
 */

/** What the composer would send with the text: the link, exactly as a word of the text, and the title the person sees. */
export interface DraftPreview { readonly url: string; readonly title: string }

const MAX_URL = 2048;
/** Core's bound for a title is 256 UTF-8 bytes (ADR-0320); a longer one is cut here, at a character boundary. */
const MAX_TITLE_BYTES = 256;
/** Clipboard markup larger than this is not read at all: a page title never needs it. */
const MAX_HTML = 64 * 1024;

/** An http(s) address with a host, as Core accepts it (ADR-0320 section 2). */
export function previewableUrl(word: string): boolean {
  if (word.length === 0 || word.length > MAX_URL) return false;
  let u: URL;
  try { u = new URL(word); } catch { return false; }
  return (u.protocol === "http:" || u.protocol === "https:") && u.hostname !== "";
}

/** The host the card shows, read from the address itself and never from the title. */
export function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ""; }
}

/** The text's links, in order, each a whole whitespace-separated word, as Core reads them. */
export function linksIn(text: string): string[] {
  return text.split(/\s+/u).filter(previewableUrl);
}

/** True while the draft still carries the link as a word; when it does not, the card is neither shown nor sent. */
export function carries(text: string, url: string): boolean {
  return text.split(/\s+/u).includes(url);
}

/** Drops control characters, folds runs of white space to one space, trims, and cuts to Core's byte bound. */
export function cleanTitle(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const folded = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim();
  const enc = new TextEncoder();
  let out = "";
  let bytes = 0;
  for (const ch of folded) {
    const n = enc.encode(ch).length;
    if (bytes + n > MAX_TITLE_BYTES) break;
    out += ch;
    bytes += n;
  }
  return out.trim();
}

/**
 * The title a paste brought with it. Browsers that copy a page's address also put a link to it with the page's title in the
 * clipboard's markup; when the pasted words carry exactly that address, its title becomes the offered card. The markup is read
 * with an inert parser: nothing in it runs or loads. Returns null when the paste holds no such pair.
 */
export function previewFromPaste(html: string | undefined, plain: string, parse: (html: string) => Document = defaultParse): DraftPreview | null {
  if (html === undefined || html === "" || html.length > MAX_HTML) return null;
  const links = linksIn(plain);
  if (links.length === 0) return null;
  let doc: Document;
  try { doc = parse(html); } catch { return null; }
  // Words inside scripts, styles and the like are not text anyone sees on the page.
  for (const hidden of Array.from(doc.querySelectorAll("script, style, template, noscript, title"))) hidden.remove();
  for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
    const href = a.getAttribute("href") ?? "";
    const url = links.find((l) => l === href || (previewableUrl(href) && new URL(href).href === new URL(l).href));
    if (url === undefined) continue;
    const title = cleanTitle(a.textContent);
    // An anchor whose words are only the address itself says nothing new.
    if (title === "" || previewableUrl(title) || title === url) continue;
    return { url, title };
  }
  return null;
}

/** DOMParser documents are inert: scripts do not run and images, styles and frames are not loaded. */
function defaultParse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}
