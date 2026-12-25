import { defineConfig, devices } from "@playwright/test";

/**
 * Takes the README's screenshots: `npm run screens -w web`. It walks the public app, makes a
 * real testnet payment, runs the checks and writes PNGs to docs/images/.
 */
export default defineConfig({
  testDir: "screens",
  timeout: 15 * 60_000,
  expect: { timeout: 120_000 },
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    channel: process.env.PW_CHANNEL,
    baseURL: process.env.E2E_URL ?? "https://corridor-production-c111f86c.up.railway.app",
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  },
});
