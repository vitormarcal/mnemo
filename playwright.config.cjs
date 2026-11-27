const { defineConfig } = require("@playwright/test");
const port = Number(process.env.MNEMO_TEST_PORT || 3211);
module.exports = defineConfig({
  testDir: "./tests/browser",
  timeout: 60_000,
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: "chromium",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "uv run --frozen python tests/browser/server.py",
    url: `http://127.0.0.1:${port}/ready`,
    timeout: 30_000,
    reuseExistingServer: false,
  },
});
