// SPDX-License-Identifier: MPL-2.0
// S3-compatible storage, a NAS included, as a store of the storage pool (ADR-0419 decision 8). Requests are signed with
// AWS Signature Version 4 and go path-style (`https://host/bucket/key`), which S3-compatible servers share. The keys stay on
// the device: the pool's list carries only the location. From a web app the bucket must allow this origin (CORS).
import type { BlobStore } from "@om/core-wasm";
import { PoolStoreError } from "./pool-beacon";

export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** "us-east-1" where the provider names none. */
  readonly region?: string;
}

export interface S3Location {
  readonly origin: string;
  readonly bucket: string;
  /** Empty, or ends in "/". */
  readonly prefix: string;
}

/** `https://host[:port]/bucket[/folder]`, the location a pool list records. Nothing else: no user, query or fragment. */
export function parseS3Location(text: string): S3Location | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const parts = url.pathname.split("/").filter((p) => p !== "");
  const [bucket, ...folder] = parts;
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || bucket === undefined) return null;
  if (!parts.every((p) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p))) return null;
  return { origin: url.origin, bucket, prefix: folder.map((p) => `${p}/`).join("") };
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (b: Uint8Array): Promise<string> => hex(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));
const hmac = async (key: Uint8Array | ArrayBuffer, text: string): Promise<ArrayBuffer> => {
  const k = await crypto.subtle.importKey("raw", key as Uint8Array<ArrayBuffer>, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(text));
};
/** RFC 3986, as SigV4 wants it: everything but unreserved characters. */
const encode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const query = (q: Readonly<Record<string, string>>): string => Object.keys(q).sort().map((k) => `${encode(k)}=${encode(q[k] ?? "")}`).join("&");

/** The `authorization` value of one request. `headers` are exactly the signed ones, lower-case names, `host` among them. */
export async function signS3(
  request: { readonly method: string; readonly path: string; readonly query: Readonly<Record<string, string>>; readonly headers: Readonly<Record<string, string>>; readonly payloadHash: string },
  credentials: S3Credentials,
  /** `YYYYMMDDTHHMMSSZ` */
  time: string,
  service = "s3",
): Promise<string> {
  const names = Object.keys(request.headers).sort();
  const canonical = [
    request.method,
    request.path.split("/").map(encode).join("/"),
    query(request.query),
    ...names.map((n) => `${n}:${(request.headers[n] ?? "").trim()}`),
    "",
    names.join(";"),
    request.payloadHash,
  ].join("\n");
  const day = time.slice(0, 8);
  const region = credentials.region ?? "us-east-1";
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", time, scope, await sha256(enc.encode(canonical))].join("\n");
  let key = await hmac(enc.encode(`AWS4${credentials.secretAccessKey}`), day);
  for (const part of [region, service, "aws4_request"]) key = await hmac(key, part);
  return `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${hex(await hmac(key, toSign))}`;
}

const unescapeXml = (s: string): string => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e] ?? "");
const tags = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map((m) => unescapeXml(m[1] ?? ""));
const MAX_PAGES = 100;

export function createS3PoolStore(opts: { readonly location: string; readonly credentials: S3Credentials; readonly fetch?: typeof fetch; readonly now?: () => Date; readonly timeoutMs?: number }): BlobStore {
  const at = parseS3Location(opts.location);
  if (!at) throw new PoolStoreError("unavailable");
  const send = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function call(method: "GET" | "PUT" | "DELETE", key: string, q: Readonly<Record<string, string>> = {}, body?: Uint8Array): Promise<Response> {
    if (!at) throw new PoolStoreError("unavailable");
    const path = key === "" ? `/${at.bucket}` : `/${at.bucket}/${at.prefix}${key}`;
    const time = (opts.now?.() ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "");
    const payloadHash = await sha256(body ?? new Uint8Array(0));
    const signed = { host: new URL(at.origin).host, "x-amz-content-sha256": payloadHash, "x-amz-date": time };
    const authorization = await signS3({ method, path, query: q, headers: signed, payloadHash }, opts.credentials, time);
    const search = query(q);
    let res: Response;
    try {
      res = await send(`${at.origin}${path.split("/").map(encode).join("/")}${search ? `?${search}` : ""}`, {
        method,
        // The browser sets `host` itself.
        headers: { authorization, "x-amz-content-sha256": payloadHash, "x-amz-date": time },
        ...(body === undefined ? {} : { body: body as Uint8Array<ArrayBuffer> }),
        credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", mode: "cors",
        signal: AbortSignal.timeout((opts.timeoutMs ?? 20_000) + Math.ceil((body?.length ?? 16 * 1024 * 1024) / 16)),
      });
    } catch {
      throw new PoolStoreError("unavailable");
    }
    if (res.ok || (res.status === 404 && method !== "PUT" && key !== "")) return res;
    throw new PoolStoreError(res.status === 401 || res.status === 403 ? "unauthorized" : res.status === 507 || res.status === 413 ? "full" : "unavailable");
  }

  /** Every `<Key>` (or, with a delimiter, `<Prefix>` of a common prefix) under `prefix`, without the store's own folder. */
  async function listing(prefix: string, delimiter?: string): Promise<string[]> {
    if (!at) throw new PoolStoreError("unavailable");
    const out: string[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await call("GET", "", { "list-type": "2", prefix: at.prefix + prefix, ...(delimiter ? { delimiter } : {}), ...(token ? { "continuation-token": token } : {}) });
      const xml = await res.text();
      const found = delimiter ? tags(xml, "Prefix").filter((p) => p !== at.prefix + prefix) : tags(xml, "Key");
      out.push(...found.filter((k) => k.startsWith(at.prefix + prefix)).map((k) => k.slice(at.prefix.length)));
      token = tags(xml, "IsTruncated")[0] === "true" ? tags(xml, "NextContinuationToken")[0] : undefined;
      if (token === undefined) return out;
    }
    throw new PoolStoreError("unavailable");
  }

  return {
    async put(name, bytes) {
      await call("PUT", name, {}, bytes);
    },
    async get(name) {
      const res = await call("GET", name);
      return res.status === 404 ? null : new Uint8Array(await res.arrayBuffer());
    },
    async delete(name) {
      await call("DELETE", name);
    },
    list: (prefix) => listing(prefix),
    async pools() {
      return (await listing("pool/", "/")).flatMap((p) => /^pool\/([0-9a-f]{64})\/$/.exec(p)?.[1] ?? []);
    },
  };
}
