// SPDX-License-Identifier: MPL-2.0
// One HTTP exchange with a Home, classified for Core's outbox: a definite typed answer, or a network failure whose
// outcome is unknown. Bearer capabilities travel only in the Authorization header or the CBOR body; nothing here puts one
// in a URL, sends a cookie, follows a redirect or leaks a referrer (ADR-0141).
import { ADMISSION_HEADER, DEVICES_PATH, MEDIA_SETTINGS_PATH, MEDIA_TURN_PATH, RELEASE_PATH, ROOMS_PATH, WATCH_PATH, USAGE_PATH, decodeHomeError, toBase64Url, type HomeErrorBody } from "@om/home-wire";

export type Exchange =
  | { readonly kind: "ok"; readonly status: number; readonly body: Uint8Array; readonly headers: Headers }
  | { readonly kind: "home"; readonly error: HomeErrorBody }
  /** The Home answered, but not with a typed error (a CDN or gateway page): the operation's outcome is unknown. */
  | { readonly kind: "gateway"; readonly status: number }
  /** No answer: refused, reset, timed out or offline. */
  | { readonly kind: "network" };

export interface HttpOptions {
  readonly fetch: typeof fetch;
  readonly timeoutMs: number;
  /** The owner's admission secret for THIS Home (feature om.admission.v1); sent only on the operations that create resources. */
  readonly admission?: Uint8Array;
}

/** Operations that create or replace the owner's own resources, the owner's other devices (ADR-0377), and the owner's media setting, usage read and release read (reads too); nothing a peer does needs the admission secret. */
const needsAdmission = (url: string, method: string): boolean => {
  const path = new URL(url).pathname;
  if (path === MEDIA_SETTINGS_PATH || path === USAGE_PATH || path === RELEASE_PATH || path === DEVICES_PATH || path.startsWith(`${DEVICES_PATH}/`)) return true;
  if (path === "/v1/pool" || path.startsWith("/v1/pool/")) return true; // the owner's storage pool (ADR-0425), reads included
  if (method === "GET") return false;
  if (method === "PUT" && path.startsWith(`${ROOMS_PATH}/`)) return true; // making a group queue (ADR-0332); the rest of it is capability only
  return path === MEDIA_TURN_PATH || path.startsWith("/v1/media/sfu/rooms") || path === "/v1/relay/queues" || (path === "/v1/push/subscription" && method === "PUT") || path === WATCH_PATH || (path === "/v1/blobs" && method === "POST") || path === "/v1/intro/tickets" || path.startsWith("/v1/discovery/descriptors/") || path.startsWith("/v1/keys/bundles/");
};

/** A file gets more time than a small request: at least this many bytes a second must get through (a slow phone connection). */
const SLOWEST_BYTES_PER_MS = 16;

export async function exchange(
  opts: HttpOptions,
  url: string,
  init: { readonly method: "GET" | "POST" | "PUT" | "DELETE"; readonly body?: Uint8Array; readonly bearer?: Uint8Array; readonly maxReplyBytes?: number; /** Extra transport headers (never a capability). */ readonly headers?: Readonly<Record<string, string>>; /** Bytes of a file moved either way, which take longer than `timeoutMs` on a slow connection. */ readonly fileBytes?: number },
): Promise<Exchange> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["content-type"] ??= "application/cbor";
  if (init.bearer !== undefined) headers["authorization"] = `Bearer ${toBase64Url(init.bearer)}`;
  if (opts.admission !== undefined && needsAdmission(url, init.method)) headers[ADMISSION_HEADER] = toBase64Url(opts.admission);
  let res: Response;
  try {
    res = await opts.fetch(url, {
      method: init.method, headers,
      ...(init.body === undefined ? {} : { body: init.body as Uint8Array<ArrayBuffer> }),
      credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", mode: "cors",
      signal: AbortSignal.timeout(opts.timeoutMs + Math.ceil((init.fileBytes ?? 0) / SLOWEST_BYTES_PER_MS)),
    });
  } catch {
    return { kind: "network" };
  }
  let body: Uint8Array;
  try {
    body = init.maxReplyBytes === undefined ? new Uint8Array(await res.arrayBuffer()) : await boundedReply(res, init.maxReplyBytes);
  } catch { return { kind: "network" }; }
  if (res.ok) return { kind: "ok", status: res.status, body, headers: res.headers };
  if ((res.headers.get("content-type") ?? "").startsWith("application/cbor")) {
    try { return { kind: "home", error: decodeHomeError(body) }; } catch { /* fall through: a malformed error body is not a typed answer */ }
  }
  return { kind: "gateway", status: res.status };
}

async function boundedReply(response: Response, max: number): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const bytes = new Uint8Array(max);
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) return bytes.subarray(0, length);
    if (part.value.byteLength > max - length) {
      await reader.cancel();
      throw new Error("Home response exceeds bound");
    }
    bytes.set(part.value, length);
    length += part.value.byteLength;
  }
}
