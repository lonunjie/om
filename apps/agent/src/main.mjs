#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// om-agent [mcp|serve|code|reset]. See apps/agent/README.md.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createBridge } from "./bridge.mjs";
import { serveMcp } from "./mcp.mjs";
import { APP_ORIGIN, PORT } from "./protocol.mjs";

const dir = process.env.OM_AGENT_DIR ?? join(homedir(), ".om-agent");
const file = join(dir, "config.json");

function load(fresh = false) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const made = { secret: randomBytes(32).toString("base64url"), apiKey: randomBytes(32).toString("base64url") };
  if (fresh) writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  else {
    try { writeFileSync(file, JSON.stringify(made), { mode: 0o600, flag: "wx" }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

const command = process.argv[2] ?? "mcp";
if (command === "code" || command === "reset") {
  const config = load(command === "reset");
  process.stdout.write(`${config.secret}\n`);
} else if (command === "mcp" || command === "serve") {
  const config = load();
  const port = Number(process.env.OM_AGENT_PORT ?? PORT);
  const extra = process.env.OM_AGENT_ORIGIN;
  const bridge = createBridge({ secret: Buffer.from(config.secret, "base64url"), apiKey: config.apiKey, origins: extra ? [APP_ORIGIN, extra] : [APP_ORIGIN] });
  let call = bridge.call;
  try {
    await bridge.listen(port);
  } catch (e) {
    if (e.code !== "EADDRINUSE" || command === "serve") throw e;
    // Another copy already holds the port (a second AI app): go through its local API.
    call = async (tool, args) => {
      const res = await fetch(`http://127.0.0.1:${port}/api`, { method: "POST", headers: { Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify({ tool, args }) });
      return res.ok ? res.json() : { error: "Another program holds the port OM uses." };
    };
  }
  if (command === "mcp") serveMcp(call).on("close", () => process.exit(0));
} else {
  process.stderr.write("usage: om-agent [mcp|serve|code|reset]\n");
  process.exit(2);
}
