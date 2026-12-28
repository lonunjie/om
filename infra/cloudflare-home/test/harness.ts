// SPDX-License-Identifier: AGPL-3.0-or-later
// Boots the real Worker bundle (the same `wrangler deploy --dry-run` output a deploy would upload) in Miniflare/workerd with
// SQLite Durable Objects. No Cloudflare account, token or network is involved.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import type { SocketTransport } from "../../sqlite-home/test/harness";

const ROOT = new URL("..", import.meta.url).pathname;
let bundled: string | undefined;

/** `OM_HOME_BUNDLE=<path to a released relay/worker.js>` runs the whole suite against that artifact instead of a fresh build of the source. */
function bundle(): string {
  if (process.env["OM_HOME_BUNDLE"]) return process.env["OM_HOME_BUNDLE"];
  if (bundled) return bundled;
  const out = mkdtempSync(join(tmpdir(), "om-home-bundle-"));
  execFileSync("pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--config", "wrangler.jsonc", "--outdir", out], { cwd: ROOT, stdio: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(out, "logs"), CI: "1" } });
  bundled = join(out, "index.js");
  return bundled;
}

export interface Home {
  readonly transport?: SocketTransport;
  readonly url: string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  dispose(): Promise<void>;
}

/**
 * A request with a body gets a connection of its own. The Home may refuse before it reads the body and workerd then closes
 * that connection; a pooled client sends the next request on it and fails with "other side closed" or ECONNRESET. Nothing
 * is retried, so a write never happens twice.
 */
function ownConnection(init: RequestInit | undefined): RequestInit | undefined {
  if (init?.body === undefined || init.body === null) return init;
  const headers = new Headers(init.headers);
  headers.set("connection", "close");
  return { ...init, headers };
}

/** Bridge adapter tests to the selected Home while retaining all request headers and bodies. */
export function providerFetch(home: Home): typeof fetch {
  return (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== new URL(home.url).origin) throw new Error("Unexpected Home origin");
    return home.fetch(url.pathname + url.search, {
      method: request.method, headers: request.headers, body: init?.body ?? null,
      redirect: request.redirect, signal: request.signal,
    });
  };
}

export async function startHome(opts: { persist?: string; port?: number; vars?: Record<string, string>; bundle?: string; blobs?: false; usage?: false; recovery?: false; push?: false; store?: true; /** Where the Home's own outgoing requests go, instead of the network (miniflare target only). */ outbound?: (request: Request) => Promise<Response>; media?: (request: Request) => Promise<Response>; realtime?: (request: Request) => Promise<Response> } = {}): Promise<Home> {
  const target = process.env["OM_PROVIDER_TEST_TARGET"];
  if (target === "sqlite" || target === "sqlite-direct" || target === "sqlite-process") {
    const { startSqliteHome } = await import("../../sqlite-home/test/harness");
    return startSqliteHome({ ...opts, direct: target === "sqlite-direct", process: target === "sqlite-process" });
  }
  const code = readFileSync(opts.bundle ?? bundle(), "utf8");
  const mf = new Miniflare({
    modules: [{ type: "ESModule", path: "index.js", contents: code }],
    compatibilityDate: "2026-06-01",
    host: "127.0.0.1",
    port: opts.port ?? 0,
    bindings: { OM_PROVIDER_ID: "om-test-home", OM_HARD_FREE_TIER: "1", ...(opts.vars ?? {}) },
    ...(opts.outbound === undefined ? {} : { outboundService: opts.outbound as never }),
    serviceBindings: { ...(opts.media === undefined ? {} : { MEDIA_TURN: opts.media }), ...(opts.realtime === undefined ? {} : { REALTIME_API: opts.realtime }) },
    durableObjects: {
      QUEUES: { className: "MailboxQueue", useSQLite: true },
      KEYS: { className: "KeyPool", useSQLite: true },
      DESCRIPTORS: { className: "DescriptorStore", useSQLite: true },
      INTRO: { className: "IntroGate", useSQLite: true },
      // A bundle released before the blob spool (OM_HOME_BUNDLE=<older worker.js>) has no such class; the Home then runs without it.
      ...(opts.usage !== false && /\bclass UsageMeter\b|\bUsageMeter = class\b/.test(code) ? { USAGE: { className: "UsageMeter", useSQLite: true } } : {}),
      ...(opts.recovery !== false && /\bRecoveryStore = class\b|\bclass RecoveryStore\b/.test(code) ? { RECOVERY: { className: "RecoveryStore", useSQLite: true } } : {}),
      ...(opts.push !== false && /\bPushHub = class\b|\bclass PushHub\b/.test(code) ? { PUSH: { className: "PushHub", useSQLite: true } } : {}),
      ...(/\bGuestRegistry = class\b|\bclass GuestRegistry\b/.test(code) ? { GUESTS: { className: "GuestRegistry", useSQLite: true } } : {}),
      ...(/\bSfuRoom = class\b|\bclass SfuRoom\b/.test(code) ? { SFU: { className: "SfuRoom", useSQLite: true } } : {}),
      ...(/\bPublicationMirror = class\b|\bclass PublicationMirror\b/.test(code) ? { PUBLICATIONS: { className: "PublicationMirror", useSQLite: true } } : {}),
      ...(/\bRoomFanout = class\b|\bclass RoomFanout\b/.test(code) ? { ROOMS: { className: "RoomFanout", useSQLite: true } } : {}),
      ...(opts.blobs !== false && /\bBlobSpool = class\b|\bclass BlobSpool\b/.test(code) ? { BLOBS: { className: "BlobSpool", useSQLite: true } } : {}),
    },
    ...(opts.store ? { r2Buckets: { OM_STORE: "om-store" } } : {}),
    ...(opts.persist ? { durableObjectsPersist: opts.persist } : {}),
  });
  const url = (await mf.ready).toString().replace(/\/$/, "");
  return {
    url,
    fetch: (path, init) => fetch(url + path, ownConnection(init)),
    dispose: () => mf.dispose(),
  };
}

export const scratch = (): { dir: string; remove(): void } => {
  const dir = mkdtempSync(join(tmpdir(), "om-home-state-"));
  return { dir, remove: () => { rmSync(dir, { recursive: true, force: true }); } };
};
