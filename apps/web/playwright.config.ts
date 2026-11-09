import { defineConfig, devices } from "@playwright/test";
import {
  APP_DATABASE_URL,
  BACKEND_PORT,
  BACKEND_URL,
  FRONTEND_PORT,
  FRONTEND_URL,
} from "./e2e/env";

const isCI = !!process.env.CI;

// Own ports, own database, own Next dist dir: the dev servers (3000/3001, reservation_db) keep running untouched
// and are never reused (`reuseExistingServer: false`).
const backendEnv = {
  PORT: String(BACKEND_PORT),
  DATABASE_URL: APP_DATABASE_URL,
  BETTER_AUTH_SECRET: "browser-test-secret-browser-test-secret-0123456789",
  BETTER_AUTH_URL: BACKEND_URL,
  FRONTEND_ORIGIN: FRONTEND_URL,
  SWEEPER_ENABLED: "false",
  RATE_LIMIT_ENABLED: "false",
  AUTH_RATE_LIMIT_ENABLED: "false",
};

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
  webServer: [
    {
      name: "backend",
      command: "node e2e/prepare-db.ts && sh ../backend/scripts/start-browser-test-server.sh",
      // [::1] instead of localhost: where connecting to a closed IPv4 port hangs (some sandboxes) the readiness probe still fails fast.
      url: `http://[::1]:${BACKEND_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 240_000,
      env: backendEnv,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      name: "frontend",
      // CI builds once and serves the production build; locally a second dev server (own dist dir) avoids a build.
      command: isCI ? `npx next build && npx next start -p ${FRONTEND_PORT}` : `npx next dev -p ${FRONTEND_PORT}`,
      url: `http://[::1]:${FRONTEND_PORT}/`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { BACKEND_URL, NEXT_DIST_DIR: ".next-e2e", NEXT_TELEMETRY_DISABLED: "1" },
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
