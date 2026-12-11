// Opt-in build for e2e/live-relay.spec.ts: the production entry (real Core, no test flags) compiled with the live reference
// Home as its build default (VITE_OM_RELAY_URL). Not part of `pnpm e2e` or CI; `pnpm e2e:live` runs it.
// The bundle is dev-signed (OM_BUNDLE_DEV) like the other e2e bundles; it is never a release.
import { execFileSync } from "node:child_process";

// The live Home to build against (the operator's, see docs/reports/2026-10-28-relay-status.md, "Deployed"). Its address
// is not kept in this public repo: set OM_LIVE_RELAY_URL.
const HOME = process.env.OM_LIVE_RELAY_URL;
if (!HOME) {
  console.error("build-live-relay: set OM_LIVE_RELAY_URL to the Home's https address");
  process.exit(2);
}
execFileSync("node", ["build/ensure-core-wasm.mjs"], { stdio: "inherit" });
execFileSync("pnpm", ["exec", "vite", "build", "--outDir", "dist-live-relay", "--emptyOutDir"], {
  stdio: "inherit",
  // A loopback target (a local Home, to compare request counts without touching the live one) needs the dev-only opt-in.
  env: { ...process.env, VITE_OM_RELAY_URL: HOME, OM_BUNDLE_DEV: "1", ...(/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(HOME) ? { VITE_OM_ALLOW_LOOPBACK_RELAY: "1" } : {}) },
});
