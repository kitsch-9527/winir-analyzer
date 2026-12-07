import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright E2E configuration for the hotech-analyzer GUI.
 *
 * Starts the vinxi dev server automatically and runs specs inside
 * the `e2e/` directory.
 */
export default defineConfig({
  testDir: ".",

  /* Maximum time one test can run for */
  timeout: 60_000,

  expect: {
    timeout: 10_000,
  },

  /* Run tests in files in parallel */
  fullyParallel: false,

  /* Fail the build on CI if you accidentally left test.only in the source code */
  forbidOnly: !!process.env.CI,

  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,

  /* Opt out of parallel tests on CI */
  workers: 1,

  /* Reporter to use */
  reporter: [
    ["list"],
    ["html", { outputFolder: "e2e-report" }],
  ],

  /* Shared settings for all projects */
  use: {
    /* Base URL to use in navigation actions */
    baseURL: "http://localhost:3000",

    /* Collect trace when retrying the failed test */
    trace: "on-first-retry",

    /* Capture screenshot on failure */
    screenshot: "only-on-failure",
  },

  /* Start the vinxi dev server before tests */
  webServer: {
    command: process.env.CI
      ? "bun run build && bun run start"
      : "bun run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
