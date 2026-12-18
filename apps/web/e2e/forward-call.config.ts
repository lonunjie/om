// SPDX-License-Identifier: MPL-2.0
// The forwarded-call browser run (ADR-0305): five Chromium devices publish and pull through the reference Home (workerd) and a
// local forwarder that really forwards media (infra/cloudflare-home/test/realtime-sfu.ts). Not part of the hermetic run:
// `playwright test -c e2e/forward-call.config.ts`.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./forward-call",
  testMatch: "run.e2e.ts",
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [["list"]],
  outputDir: "../test-results",
  use: { baseURL: "http://localhost:4182", trace: "retain-on-failure" },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--disable-features=WebRtcHideLocalIpsWithMdns", "--allow-loopback-in-peer-connection"] } },
  }],
  webServer: [{ command: "pnpm exec vite build --config e2e/forward-call/vite.config.ts && pnpm exec vite preview --config e2e/forward-call/vite.config.ts", cwd: "..", url: "http://localhost:4182", reuseExistingServer: true }],
});
