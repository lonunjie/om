// SPDX-License-Identifier: MPL-2.0
// The loopback server: the OM web app long-polls it for requests, and scripts call its local API.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { APP_ORIGIN, TOOLS, mac, same } from "./protocol.mjs";

const MAX_BODY = 2 * 1024 * 1024;
const NOT_OPEN = "OM is not connected. Open OM in the browser on this computer and check Settings > Devices > Agent access.";

/**
 * @param {{ secret: Buffer, apiKey: string, origins?: string[], pollMs?: number, answerMs?: number, idleMs?: number }} options
 */
export function createBridge({ secret, apiKey, origins = [APP_ORIGIN], pollMs = 25_000, answerMs = 300_000, idleMs = 60_000 }) {
  /** Open handshakes by the program's nonce, and the one app session. */
  const hellos = new Map();
  let session = null;
  const queue = [];
  const waiting = new Map();
  let poll = null;
  let nextId = 1;

  const connected = () => session !== null && (poll !== null || Date.now() - session.seen < idleMs);

  function handOut() {
    if (poll === null || queue.length === 0 || session === null) return;
    const { res, timer } = poll;
    poll = null;
    clearTimeout(timer);
    const { id, body } = queue.shift();
    send(res, 200, { id, body, mac: mac(session.key, id, body) });
  }

  function fail(reason) {
    queue.length = 0;
    for (const [id, w] of waiting) w.done({ error: reason }), waiting.delete(id);
  }

  /**
   * Runs one tool call through the app. Never throws.
   * @returns {Promise<{ result?: unknown, error?: string }>}
   */
  function call(tool, args = {}) {
    if (!TOOLS.some((t) => t.name === tool)) return Promise.resolve({ error: "unknown tool" });
    if (!connected()) return Promise.resolve({ error: NOT_OPEN });
    const id = String(nextId++);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        const at = queue.findIndex((q) => q.id === id);
        if (at >= 0) queue.splice(at, 1);
        resolve({ error: at >= 0 ? NOT_OPEN : "No answer from OM yet. The person may still need to approve it there." });
      }, answerMs);
      waiting.set(id, { done: (answer) => { clearTimeout(timer); resolve(answer); } });
      queue.push({ id, body: JSON.stringify({ tool, args }) });
      handOut();
    });
  }

  async function handle(req, res) {
    const port = server.address()?.port;
    // A page on another origin, or a name that only resolves here (DNS rebinding), gets nothing.
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { error: "wrong host" });
    const origin = req.headers.origin;
    if (req.url === "/api") {
      if (origin !== undefined) return send(res, 403, { error: "not for web pages" });
      if (req.method !== "POST" || !same(req.headers.authorization ?? "", `Bearer ${apiKey}`)) return send(res, 401, { error: "unauthorized" });
      const { tool, args } = await readJson(req);
      return send(res, 200, await call(tool, args));
    }
    if (origin === undefined || !origins.includes(origin)) return send(res, 403, { error: "wrong origin" });
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Private-Network": "true", "Access-Control-Max-Age": "600" });
      return res.end();
    }
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    const body = await readJson(req);
    if (req.url === "/app/hello") {
      if (typeof body.appNonce !== "string" || body.appNonce.length < 16 || body.appNonce.length > 64) return send(res, 400, { error: "bad nonce" });
      const agentNonce = randomBytes(18).toString("base64url");
      hellos.set(agentNonce, body.appNonce);
      if (hellos.size > 8) hellos.delete(hellos.keys().next().value);
      return send(res, 200, { agentNonce, proof: mac(secret, "program", body.appNonce, agentNonce) });
    }
    if (req.url === "/app/open") {
      const appNonce = hellos.get(body.agentNonce);
      hellos.delete(body.agentNonce);
      if (appNonce === undefined || !same(body.proof, mac(secret, "app", appNonce, body.agentNonce))) return send(res, 401, { error: "wrong code" });
      // One app at a time: a second tab or a new start takes over.
      endPoll();
      fail("OM reconnected. Try again.");
      session = { token: randomBytes(24).toString("base64url"), key: Buffer.from(mac(secret, "session", appNonce, body.agentNonce), "base64url"), seen: Date.now() };
      return send(res, 200, { session: session.token });
    }
    if (session === null || !same(req.headers.authorization ?? "", `Bearer ${session.token}`)) return send(res, 401, { error: "no session" });
    session.seen = Date.now();
    if (req.url === "/app/next") {
      endPoll();
      const timer = setTimeout(endPoll, pollMs);
      poll = { res, timer };
      res.on("close", () => { if (poll?.res === res) { clearTimeout(timer); poll = null; } });
      return handOut();
    }
    if (req.url === "/app/reply") {
      const w = waiting.get(body.id);
      waiting.delete(body.id);
      w?.done(typeof body.error === "string" ? { error: body.error } : { result: body.result });
      return send(res, 200, {});
    }
    if (req.url === "/app/close") {
      session = null;
      endPoll();
      fail("OM disconnected.");
      return send(res, 200, {});
    }
    return send(res, 404, { error: "not found" });
  }

  function endPoll() {
    if (poll === null) return;
    const { res, timer } = poll;
    poll = null;
    clearTimeout(timer);
    res.writeHead(204);
    res.end();
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) send(res, 400, { error: "bad request" }); });
  });

  return {
    server,
    call,
    connected,
    /** @type {(port: number) => Promise<number>} */
    listen: (port) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(server.address().port); });
    }),
    /** @type {() => Promise<void>} */
    close: () => new Promise((resolve) => {
      endPoll();
      fail("The agent program stopped.");
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

function send(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Error("too large");
    parts.push(part);
  }
  const value = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
  if (value === null || typeof value !== "object") throw new Error("not an object");
  return value;
}
