import { defineConfig, devices } from "@playwright/test";

const origin = "http://127.0.0.1:5182";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
    launchOptions: { executablePath: process.env.ODIN_CHROMIUM_PATH || undefined },
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["iPhone 13"], browserName: "chromium" } },
  ],
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 5182 --strictPort",
    url: origin,
    env: {
      VITE_API_BASE_URL: origin,
      VITE_SUPABASE_URL: origin,
      VITE_SUPABASE_PUBLISHABLE_KEY: "local-test-key",
      VITE_SENTRY_DSN: "",
    },
  },
});
