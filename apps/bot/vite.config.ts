// SPDX-License-Identifier: MPL-2.0
// One file a person runs with `node apps/bot/dist/om-bot.mjs`. Node built-ins stay imports.
import { builtinModules } from "node:module";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    ssr: "src/main.ts",
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: "om-bot.mjs" }, external: [...builtinModules, /^node:/] },
  },
  ssr: { noExternal: true },
});
