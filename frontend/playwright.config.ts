import { defineConfig, devices } from "@playwright/test";

// End-to-end tests against a real Julia server serving the built front end (dist).
const port = 8766;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1, // one server and one shared sketch
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://127.0.0.1:${port}/`, viewport: { width: 1400, height: 900 }, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 900 } } }],
  webServer: {
    command: `julia --project=.. -e "using Sketch2DApp; wait(serve(; port = ${port}, launch = false))"`,
    url: `http://127.0.0.1:${port}/`,
    timeout: 600_000, // includes precompiling on a fresh machine
    reuseExistingServer: !process.env.CI,
    stdout: "pipe",
  },
});
