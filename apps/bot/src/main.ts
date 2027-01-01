// SPDX-License-Identifier: MPL-2.0
// om-bot init <beacon-url> | card [name] | run. See apps/bot/README.md. It runs no command and opens no file it hears of: what
// people write comes out as one JSON line each, and what to answer goes in the same way.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { instantiateCore } from "@om/core-wasm";
import { createHttpProvider, parseProviderUrl } from "@om/provider-http";
import { fileSecretStore, readJson, writeJson } from "./files";
import { BotRunner, type BotDeps, type Saved } from "./runner";

const POLL_MS = 3000;
const RENEW_MS = 3600_000;

interface Config { home: string; admission?: string }

const dir = process.env["OM_BOT_DIR"] ?? join(homedir(), ".om-bot");
const say = (line: unknown): void => { process.stdout.write(`${JSON.stringify(line)}\n`); };
const stop = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

async function deps(config: Config): Promise<BotDeps> {
  // The packaged folder (pack.mjs) has the module beside the program; a build in the repository has it in its package.
  const beside = new URL("./om_wasm_groups.wasm", import.meta.url);
  const module = process.env["OM_BOT_WASM"] ?? (existsSync(beside) ? beside : new URL("../../../packages/om-core-wasm/dist/om_wasm_groups.wasm", import.meta.url));
  // Plain http is for a Beacon on this computer, in tests, and only when asked for.
  const allowLoopbackHttp = process.env["OM_BOT_ALLOW_LOOPBACK"] === "1";
  const home = parseProviderUrl(config.home, { allowLoopbackHttp }) ?? stop("The Beacon address must start with https://");
  const provider = createHttpProvider({
    config: home,
    secrets: fileSecretStore(dir),
    webSocket: false,
    allowLoopbackHttp,
    ...(config.admission === undefined ? {} : { admission: new Uint8Array(Buffer.from(config.admission, "hex")) }),
  });
  return { core: await instantiateCore(await readFile(module)), provider, save: (saved) => writeJson(dir, "bot.json", saved) };
}

async function open(): Promise<BotRunner> {
  const config = (await readJson<Config>(dir, "config.json")) ?? stop("Run `om-bot init <beacon-url>` first.");
  const saved = (await readJson<Saved>(dir, "bot.json")) ?? stop("Run `om-bot init <beacon-url>` first.");
  return BotRunner.open(await deps(config), saved);
}

async function run(bot: BotRunner): Promise<void> {
  // One step at a time: the bot's state is read and written whole.
  let last: Promise<unknown> = Promise.resolve();
  const next = <T>(step: () => Promise<T>): Promise<T | undefined> => {
    const done = last.then(step).catch((e: unknown) => {
      say({ kind: "error", error: e instanceof Error ? e.message : String(e) });
      return undefined;
    });
    last = done;
    return done;
  };
  await next(() => bot.renew(true));
  createInterface({ input: process.stdin }).on("line", (line) => {
    void next(async () => {
      const { conversationId, text } = JSON.parse(line) as { conversationId?: unknown; text?: unknown };
      if (typeof conversationId !== "string" || typeof text !== "string") throw new Error("expected {\"conversationId\":...,\"text\":...}");
      say({ kind: "sent", id: await bot.send(conversationId, text) });
    });
  });
  let renewed = Date.now();
  for (;;) {
    for (const heard of (await next(() => bot.poll())) ?? []) say(heard);
    if (Date.now() - renewed > RENEW_MS) {
      renewed = Date.now();
      await next(() => bot.renew(false));
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

const [command, argument] = process.argv.slice(2);
if (command === "init") {
  const beacon = argument ?? stop("om-bot init <beacon-url>");
  if ((await readJson(dir, "bot.json")) !== undefined) stop(`There is already a bot in ${dir}.`);
  const config: Config = { home: beacon, ...(process.env["OM_BOT_ADMISSION"] === undefined ? {} : { admission: process.env["OM_BOT_ADMISSION"] }) };
  const bot = await BotRunner.create(await deps(config), randomBytes(32).toString("hex"));
  await writeJson(dir, "config.json", config);
  const { serviceId, endpointId, endpointKey } = bot.about();
  say({ serviceId, endpointId, endpointKey });
} else if (command === "card") {
  const bot = await open();
  say({ link: await bot.card(argument ?? "Bot") });
} else if (command === "run") {
  await run(await open());
} else {
  stop("om-bot init <beacon-url> | card [name] | run");
}
