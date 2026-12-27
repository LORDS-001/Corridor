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
    // The script zooms the page 1.5 times, so it is laid out as at 1280 by 720.
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    video: { mode: "on", size: { width: 1920, height: 1080 } },
  },
});
