// SPDX-License-Identifier: MPL-2.0
// The parts of the Model Context Protocol (stdio, JSON-RPC 2.0, one message a line) that a tool server needs.
import { createInterface } from "node:readline";
import { TOOLS } from "./protocol.mjs";

/** @param {(tool: string, args: object) => Promise<{ result?: unknown, error?: string }>} call */
export async function answer(message, call) {
  const { id, method, params } = message;
  if (id === undefined) return null; // a notification needs no answer
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return reply({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "om", version: "0.1.0" } });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") {
    const out = await call(params?.name, params?.arguments ?? {});
    const text = out.error ?? JSON.stringify(out.result ?? {});
    return reply({ content: [{ type: "text", text }], isError: out.error !== undefined });
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } };
}

export function serveMcp(call, input = process.stdin, output = process.stdout) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message === null || typeof message !== "object") return;
    void answer(message, call).then((out) => { if (out !== null) output.write(`${JSON.stringify(out)}\n`); });
  });
  return lines;
}
