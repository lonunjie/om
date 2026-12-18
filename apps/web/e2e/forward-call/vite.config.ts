// SPDX-License-Identifier: MPL-2.0
// Serves the forwarded-call test page (forward-call.config.ts). Engineering test only.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  define: { __OM_DEV_BUNDLE__: "true", __OM_RELEASE_BUILD__: "false" },
  // Built, then served by `vite preview`: the media worker is a classic script, as in a product build.
  build: { outDir: fileURLToPath(new URL("../../dist-forward-call", import.meta.url)), emptyOutDir: true },
  preview: { port: 4182, strictPort: true },
  server: { port: 4182, strictPort: true, fs: { allow: [fileURLToPath(new URL("../../../..", import.meta.url))] } },
});
