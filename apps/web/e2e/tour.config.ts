import { defineConfig, devices } from "@playwright/test";
import { E2E_ADMISSION_HASH, LOCKED_RELAY } from "./admission-fixture.ts";

const APP = "http://localhost:4179";
const args = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];

export default defineConfig({
  testDir: ".",
  testMatch: "tour.spec.ts",
  expect: { timeout: 30_000 },
  workers: 1,
  use: { actionTimeout: 30_000 },
  reporter: [["line"]],
  outputDir: "../test-results/tour-output",
  webServer: [
    { command: "node ../../infra/cloudflare-home/test/serve.ts 8789", cwd: "..", url: `${LOCKED_RELAY}/healthz`, timeout: 180_000, env: { OM_ADMISSION: E2E_ADMISSION_HASH } },
    { command: "pnpm exec vite preview --outDir dist-setup-e2e --port 4179 --strictPort", cwd: "..", url: APP, env: { OM_E2E_CONNECT_SRC: LOCKED_RELAY } },
  ],
  projects: [{ name: "phone-chromium", use: { ...devices["Pixel 7"], launchOptions: { args } } }],
});
