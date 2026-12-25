import { defineConfig, devices } from "@playwright/test";

/**
 * Records the demo video: `npm run video -w web`. It walks the public app, makes a
 * real testnet payment and writes a .webm under web/test-results/.
 */
export default defineConfig({
  testDir: "video",
  timeout: 15 * 60_000,
  expect: { timeout: 120_000 },
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    channel: process.env.PW_CHANNEL,
    baseURL: process.env.E2E_URL ?? "https://corridor-production-c111f86c.up.railway.app",
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    video: { mode: "on", size: { width: 1280, height: 720 } },
  },
});
