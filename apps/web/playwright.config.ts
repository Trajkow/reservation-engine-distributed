import { defineConfig, devices } from "@playwright/test";
import { FRONTEND_URL } from "./e2e/env";

const isCI = !!process.env.CI;

// The tests run against the Compose stack (`pnpm stack:e2e` from the repo root: sweeper and rate limits off), so
// there is no webServer here. The monolith's specs are unchanged; only the setup moved (e2e/env.ts, e2e/helpers/db.ts).
export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: FRONTEND_URL,
    locale: "en-US",
    // The app shows times in the browser's zone; UTC keeps the expectations free of DST.
    timezoneId: "UTC",
    trace: isCI ? "retain-on-failure" : "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      name: "iphone-13",
      // Only Chromium is installed; keep the iPhone 13 viewport, touch and user agent.
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
      testMatch: /(booking|my-reservations)\.spec\.ts/,
    },
  ],
});
