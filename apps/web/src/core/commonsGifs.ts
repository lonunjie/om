// Wikimedia Commons as a GIF source (ADR-0475): anonymous, straight from this device, only after the person turned it on.
// The switch is per device, like link previews: off unless the stored value is exactly "on".
import type { GifResult, GifSource } from "../../../../packages/om-ui/src/expressive/gif";

const KEY = "om.gif.commons";
// eslint-disable-next-line no-restricted-syntax -- ADR-0475: this provider's address, asked only after the person turns it on
const API = "https://commons.wikimedia.org/w/api.php";
const MEDIA_HOST = "upload.wikimedia.org";
/** Wikimedia asks callers to name themselves; a browser cannot set User-Agent. */
const AGENT = "OM (https://github.com/lonunjie/om)";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

const plain = (html: string): string => html.replace(/<[^>]*>/g, " ")
  .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", nbsp: " " })[e] ?? " ")
  .replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 120);

const on = (value: unknown, host: string): string => {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === host ? url.href : "";
  } catch { return ""; }
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => typeof v === "object" && v !== null ? v as Rec : {};
const meta = (info: Rec, name: string): string => {
  const value = rec(rec(info["extmetadata"])[name])["value"];
  return typeof value === "string" ? value : "";
};

function result(page: unknown, maxBytes: number): (GifResult & { readonly order: number }) | null {
  const p = rec(page);
  const info = rec(Array.isArray(p["imageinfo"]) ? p["imageinfo"][0] : undefined);
  const url = on(info["url"], MEDIA_HOST), previewUrl = on(info["thumburl"], MEDIA_HOST) || url;
  const pageUrl = on(info["descriptionurl"], new URL(API).hostname);
  const size = info["size"], license = plain(meta(info, "LicenseShortName"));
  if (info["mime"] !== "image/gif" || url === "" || pageUrl === "" || license === "" || typeof size !== "number" || size > maxBytes) return null;
  const licenseUrl = meta(info, "LicenseUrl");
  return {
    id: pageUrl, pageUrl, url, previewUrl, size, license,
    licenseUrl: /^https?:\/\//.test(licenseUrl) ? plain(licenseUrl) : "",
    title: plain(typeof p["title"] === "string" ? p["title"].replace(/^File:/, "").replace(/\.gif$/i, "") : ""),
    author: plain(meta(info, "Artist")),
    order: typeof p["index"] === "number" ? p["index"] : 0,
  };
}

export function commonsGifs(fetcher: typeof fetch = (input, init) => fetch(input, init)): GifSource {
  let visit = false;
  const enabled = (): boolean => { try { return storage()?.getItem(KEY) === "on" || visit; } catch { return visit; } };
  const get = async (url: string, signal: AbortSignal, headers?: Record<string, string>): Promise<Response> => {
    if (!enabled()) throw new Error("GIF search is off");
    const response = await fetcher(url, { signal, credentials: "omit", referrerPolicy: "no-referrer", ...(headers === undefined ? {} : { headers }) });
    if (!response.ok) throw new Error(`GIF request failed (${String(response.status)})`);
    return response;
  };
  const bytes = async (url: string, signal: AbortSignal, max: number): Promise<Uint8Array> => {
    if (on(url, MEDIA_HOST) === "") throw new Error("not a Commons file");
    const body = new Uint8Array(await (await get(url, signal)).arrayBuffer());
    if (body.length > max) throw new Error("GIF too large");
    return body;
  };
  return {
    enabled,
    setEnabled: (value) => {
      visit = value;
      try { if (value) storage()?.setItem(KEY, "on"); else storage()?.removeItem(KEY); }
      catch { /* a browser that refuses storage keeps the choice for this visit only */ }
    },
    async search(query, maxBytes, signal) {
      const params = new URLSearchParams({
        action: "query", format: "json", formatversion: "2", origin: "*", generator: "search",
        gsrsearch: `filemime:image/gif ${query}`, gsrnamespace: "6", gsrlimit: "24", prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata", iiurlwidth: "200", iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl",
      });
      const body = rec(await (await get(`${API}?${params.toString()}`, signal, { "Api-User-Agent": AGENT })).json());
      // Wikimedia reports "too busy" and the like in an ordinary reply.
      if (body["error"] !== undefined) throw new Error("GIF search refused");
      const pages = rec(body["query"])["pages"];
      return (Array.isArray(pages) ? pages : []).flatMap((page) => result(page, maxBytes) ?? []).sort((a, b) => a.order - b.order);
    },
    preview: (r, signal) => bytes(r.previewUrl, signal, r.size),
    file: (r, signal) => bytes(r.url, signal, r.size),
  };
}
