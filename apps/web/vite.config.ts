import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build as viteBuild, defineConfig, loadEnv, type Plugin, type UserConfig } from "vite";
import { privacyPlugin } from "./build/privacy.ts";
import { landingPlugin } from "./build/landing.ts";
import { licensesPlugin } from "./build/licenses.ts";
import { moduleTable } from "./build/modules-table.ts";
import { bundleManifestPlugin } from "./build/plugin.ts";
import { SECURITY_HEADERS, cspHeader, headersFile } from "./csp.ts";
import { isRootPinned } from "./src/update/release-key.ts";
import { scopeReleaseGuard } from "./src/host/scope/release-guard.ts";

const emitHeaders = (): Plugin => ({
  name: "om-emit-headers",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "_headers", source: headersFile() });
  },
});

// The service worker is registered as a CLASSIC script at a stable URL (/sw.js), so it must be one self-contained file. Built as a
// second entry it shared a chunk with the app (both use @noble/hashes) and a classic worker cannot import it: registration failed
// silently and no production build had a service worker. It is therefore bundled on its own (IIFE, nothing shared) and emitted
// as /sw.js before the bundle manifest is computed.
/** The worker carries the release version: browsers only reinstall a service worker whose bytes changed, and the install is what stages a new bundle. */
const serviceWorker = (bundleVersion: string): Plugin => ({
  name: "om-service-worker",
  async generateBundle() {
    const out = await viteBuild({
      configFile: false,
      logLevel: "silent",
      plugins: dev ? [] : [scopeReleaseGuard()],
      define: { __OM_DEV_BUNDLE__: JSON.stringify(dev), __OM_BUNDLE_VERSION__: JSON.stringify(bundleVersion) },
      build: {
        write: false,
        target: "es2023",
        sourcemap: false,
        minify: true,
        lib: { entry: new URL("./src/sw/sw.ts", import.meta.url).pathname, formats: ["iife"], name: "OmServiceWorker", fileName: () => "sw.js" },
      },
    });
    const outputs = (Array.isArray(out) ? out : [out]).flatMap((o) => ("output" in o ? o.output : []));
    const chunk = outputs.find((o) => o.type === "chunk");
    if (chunk === undefined) throw new Error("service worker build produced no chunk");
    if (/^\s*(import|export)\b|\bimport\s*\(|\bimportScripts\b/m.test(chunk.code)) throw new Error("service worker bundle must be self-contained (no import/export/importScripts)");
    this.emitFile({ type: "asset", fileName: "sw.js", source: chunk.code });
  },
});

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
// The short commit the build is made from, shown with the version in Help and about. The same commit always gives the same value, so
// builds stay reproducible; a tree that is not a git checkout (a source archive) says "unknown".
const commit = ((): string => {
  const pinned = process.env["OM_GIT_COMMIT"];
  if (pinned) return pinned.slice(0, 8);
  try { return execFileSync("git", ["rev-parse", "--short=8", "HEAD"], { cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "unknown"; }
})();
const dev = process.env["OM_BUNDLE_DEV"] === "1";

// Local end-to-end only: the preview server may additionally allow loopback http origins (and their ws origins, for the wake channel) for the local reference Homes
// (one, or several separated by spaces: a person with a backup delivery service has two). Never applied to the emitted `_headers`, and anything that is not a loopback origin is ignored.
function localRelayCsp(): Record<string, string> {
  const origins = (process.env["OM_E2E_CONNECT_SRC"] ?? "").split(/\s+/).filter((o) => /^http:\/\/(127\.0\.0\.1|([a-z0-9-]+\.)?localhost)(:\d{2,5})?$/.test(o));
  if (origins.length === 0) return {};
  const extra = origins.flatMap((o) => [o, o.replace(/^http/, "ws")]).join(" ");
  return { "Content-Security-Policy": cspHeader().replace("connect-src 'self' https: wss:", `connect-src 'self' https: wss: ${extra}`) };
}

const config = (): UserConfig => ({
  assetsInclude: ["**/*.ompack"],
  plugins: [
    react(), landingPlugin(), privacyPlugin(), emitHeaders(), serviceWorker(version),
    // licenses.txt for Settings > Help and about, from what is really in this build (a signed release must list the Core's crates too).
    licensesPlugin({ repo: fileURLToPath(new URL("../..", import.meta.url)), strict: process.env["OM_RELEASE_BUILD"] === "1" }),
    ...(dev ? [] : [scopeReleaseGuard()]),
    bundleManifestPlugin({ version, dev, modules: moduleTable(version) }),
  ],
  // __OM_RELEASE_BUILD__: true only in a signed release built by build/release.mjs; src/core/roomsRelease.ts keeps Rooms out of it (ADR-0301).
  // __OM_WASM_MODULES__: the digests of the two Core modules, compiled into the bundle (covered by the manifest signature; see src/update/modules.ts).
  define: { __OM_DEV_BUNDLE__: JSON.stringify(dev), __OM_VERSION__: JSON.stringify(version), __OM_BUILD__: JSON.stringify(commit), __OM_WASM_MODULES__: JSON.stringify(moduleTable(version)), __OM_RELEASE_BUILD__: JSON.stringify(process.env["OM_RELEASE_BUILD"] === "1"),
    // __OM_CANARY__ (ADR-0340): every production and signed release build turns on all built features (src/core/canary.ts).
    __OM_CANARY__: JSON.stringify(!dev) },
  build: {
    target: "es2023",
    sourcemap: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  preview: { headers: { ...SECURITY_HEADERS, ...localRelayCsp() } },
});

// R-072 / audit H1: the bundle content is chosen by these flags (src/main.tsx). A production-mode build that sets one
// without the explicit dev-bundle switch would ship a harness or the in-page TEST loopback provider as if it were
// the product, so it does not build at all. VITE_OM_RELAY_URL is on the list since ADR-0186: a signed build never carries
// a relay; every person sets up their own in onboarding.
// VITE_OM_GROUPS left this list when the groups module became a signed, lazily loaded second asset (ADR-0187; deviations D65 to D69). It no longer exists as a flag:
// groups ship in every build and the module is fetched, verified and loaded only when a person first uses groups.
// VITE_OM_SCOPE_ENGINES (ADR-0299) starts the engineering entry over the engineering Core module: a dev bundle only, like the rest.
const TEST_FLAGS = ["VITE_OM_DEV_HARNESS", "VITE_OM_E2E_CORE", "VITE_OM_ALLOW_LOOPBACK_RELAY", "VITE_OM_RELAY_URL", "VITE_OM_CALLS", "VITE_OM_SCOPE_ENGINES", "VITE_OM_GROUP_CALLS", "VITE_OM_EXPRESSIVE_MEDIA", "VITE_OM_PORTABILITY", "VITE_OM_LOCAL_DELIVERY"] as const;

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "VITE_OM_"), ...process.env };
  const set: string[] = TEST_FLAGS.filter((k) => (env[k] ?? "") !== "");
  if (mode === "production" && set.length > 0 && !dev) {
    throw new Error(
      `refusing a production build with ${set.join(", ")} set and OM_BUNDLE_DEV unset: that would ship a test build as the product (R-072)`,
    );
  }
  // Audit B2: a release build (build/release.mjs sets OM_RELEASE_BUILD) cannot exist until the offline root key is pinned
  // (src/update/release-key.ts). Plain production builds (`pnpm build`, checks) and dev bundles are unaffected.
  if (process.env["OM_RELEASE_BUILD"] === "1" && !dev && !isRootPinned()) {
    throw new Error("refusing a release build: the offline ROOT public key is not pinned yet (key ceremony pending, see deploy/KEY-CEREMONY.md; set ROOT_KEYS in src/update/release-key.ts)");
  }
  return config();
});
