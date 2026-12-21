import { defineConfig, devices } from "@playwright/test";

/** Set E2E_URL to test an app that is already running, such as the public one. */
const url = process.env.E2E_URL ?? "http://localhost:4173";

export default defineConfig({
  testDir: "e2e",
  // The payment test waits for real testnet ledgers.
  timeout: 180_000,
  expect: { timeout: 30_000 },
  retries: process.env.CI ? 2 : 0,
  workers: 2,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    // PW_CHANNEL=chrome uses the installed browser instead of Playwright's own.
    channel: process.env.PW_CHANNEL,
    baseURL: url,
    trace: "on-first-retry",
  },
  webServer: process.env.E2E_URL
    ? undefined
    : {
        command: "npm run build && npm run preview -- --port 4173 --strictPort",
        url,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
