// SPDX-License-Identifier: MPL-2.0
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createBridge } from "./bridge.mjs";
import { answer } from "./mcp.mjs";
import { mac } from "./protocol.mjs";

const secret = Buffer.alloc(32, 7);
const apiKey = "k".repeat(43);
const ORIGIN = "https://omchat.app";
let bridge: ReturnType<typeof createBridge> | null = null;
afterEach(async () => { await bridge?.close(); bridge = null; });

async function start(options: { answerMs?: number; pollMs?: number } = {}) {
  bridge = createBridge({ secret, apiKey, ...options });
  const port = await bridge.listen(0);
  return { bridge, port };
}

/** node:http, because fetch does not let a test set Origin or Host. */
function post(port: number, path: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN }): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      let text = "";
      res.on("data", (d: Buffer) => { text += d.toString(); });
      res.on("end", () => { resolve({ status: res.statusCode ?? 0, body: text === "" ? {} : JSON.parse(text) as Record<string, unknown> }); });
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

async function connect(port: number, code = secret) {
  const appNonce = "n".repeat(24);
  const hello = await post(port, "/app/hello", { appNonce });
  const agentNonce = hello.body.agentNonce as string;
  expect(hello.body.proof).toBe(mac(secret, "program", appNonce, agentNonce));
  const open = await post(port, "/app/open", { agentNonce, proof: mac(code, "app", appNonce, agentNonce) });
  return { open, key: Buffer.from(mac(code, "session", appNonce, agentNonce), "base64url"), auth: { origin: ORIGIN, authorization: `Bearer ${String(open.body.session)}` } };
}

describe("om-agent", () => {
  it("carries a request to the app, MACed, and its answer back", async () => {
    const { bridge, port } = await start();
    const app = await connect(port);
    const asked = bridge.call("read_chat", { chat: "c1" });
    const next = await post(port, "/app/next", {}, app.auth);
    const { id, body, mac: tag } = next.body as { id: string; body: string; mac: string };
    expect(tag).toBe(mac(app.key, id, body));
    expect(JSON.parse(body)).toEqual({ tool: "read_chat", args: { chat: "c1" } });
    await post(port, "/app/reply", { id, result: { messages: [] } }, app.auth);
    expect(await asked).toEqual({ result: { messages: [] } });
  });

  it("refuses the wrong code, other origins, other host names and a missing session", async () => {
    const { bridge, port } = await start();
    expect((await connect(port, Buffer.alloc(32, 9))).open.status).toBe(401);
    expect((await post(port, "/app/hello", { appNonce: "n".repeat(24) }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(port, "/app/hello", { appNonce: "n".repeat(24) }, {})).status).toBe(403);
    expect((await post(port, "/app/hello", { appNonce: "n".repeat(24) }, { origin: ORIGIN, host: `evil.example:${String(port)}` })).status).toBe(403);
    expect((await post(port, "/app/next", {}, { origin: ORIGIN, authorization: "Bearer nope" })).status).toBe(401);
    expect(await bridge.call("list_chats")).toHaveProperty("error");
    expect(await bridge.call("delete_account")).toEqual({ error: "unknown tool" });
  });

  it("serves the local API with its own key, and never to a web page", async () => {
    const { port } = await start();
    const call = { tool: "list_chats", args: {} };
    expect((await post(port, "/api", call, {})).status).toBe(401);
    expect((await post(port, "/api", call, { origin: ORIGIN, authorization: `Bearer ${apiKey}` })).status).toBe(403);
    const ok = await post(port, "/api", call, { authorization: `Bearer ${apiKey}` });
    expect(ok.body.error).toContain("not connected");
  });

  it("gives up on an app that never answers", async () => {
    const { bridge, port } = await start({ answerMs: 50 });
    const app = await connect(port);
    const asked = bridge.call("list_chats");
    await post(port, "/app/next", {}, app.auth);
    expect((await asked).error).toContain("No answer");
  });

  it("speaks MCP", async () => {
    const call = () => Promise.resolve({ error: "closed" });
    expect(await answer({ jsonrpc: "2.0", method: "notifications/initialized" }, call)).toBeNull();
    const list = await answer({ jsonrpc: "2.0", id: 1, method: "tools/list" }, call) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["list_chats", "read_chat", "write_draft", "send_message"]);
    expect(await answer({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_chats" } }, call)).toMatchObject({ result: { isError: true, content: [{ text: "closed" }] } });
  });
});
