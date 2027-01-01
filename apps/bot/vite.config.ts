// SPDX-License-Identifier: MPL-2.0
// One file a person runs with `node apps/bot/dist/om-bot.mjs`. Node built-ins stay imports.
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { licensesPlugin } from "../web/build/licenses";

export default defineConfig({
  // licenses.txt, from what is really in this build; a packaged folder (pack.mjs) must list the Core's crates.
  plugins: [licensesPlugin({ repo: fileURLToPath(new URL("../..", import.meta.url)), strict: process.env["OM_BOT_PACK"] === "1" })],
  build: {
    ssr: "src/main.ts",
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: "om-bot.mjs", codeSplitting: false }, external: [...builtinModules, /^node:/] },
  },
  ssr: { noExternal: true },
});
