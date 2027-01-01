// SPDX-License-Identifier: MPL-2.0
// Puts the bot program into one folder that runs on its own with Node 24: the program, Core's module, the notices, the run
// guide and a SHA256SUMS over them. Builds both from this checkout, so the same commit with the pinned tools gives the same
// files. It signs and publishes nothing.
// Usage: node apps/bot/pack.mjs [--out <dir>]    (default: apps/bot/dist-pack)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
const at = process.argv.indexOf("--out");
const out = resolve(at < 0 ? join(here, "dist-pack") : process.argv[at + 1]);
const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const dir = join(out, `om-bot-${version}`);

const run = (args, env = {}) => {
  const done = spawnSync("pnpm", args, { cwd: repo, stdio: "inherit", env: { ...process.env, ...env } });
  if (done.status !== 0) throw new Error(`pnpm ${args.join(" ")} failed`);
};

// Never a module left over from another checkout.
run(["--filter", "@om/core-wasm", "build:wasm:groups"]);
// A packaged folder must list what is in it, so a notice that cannot be read stops the build.
run(["--filter", "@om/bot", "build"], { OM_BOT_PACK: "1" });

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
copyFileSync(join(here, "dist/om-bot.mjs"), join(dir, "om-bot.mjs"));
copyFileSync(join(here, "dist/licenses.txt"), join(dir, "licenses.txt"));
copyFileSync(join(repo, "packages/om-core-wasm/dist/om_wasm_groups.wasm"), join(dir, "om_wasm_groups.wasm"));
copyFileSync(join(repo, "LICENSES/MPL-2.0.txt"), join(dir, "MPL-2.0.txt"));
copyFileSync(join(here, "RUN.md"), join(dir, "README.md"));
const sums = readdirSync(dir).sort().map((name) => `${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}  ${name}\n`).join("");
writeFileSync(join(dir, "SHA256SUMS"), sums);
process.stdout.write(`${dir}\n${sums}`);
