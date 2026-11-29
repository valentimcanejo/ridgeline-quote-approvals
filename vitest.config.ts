import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The stock client tests use real timers with small backoffs; keep a safe ceiling.
    testTimeout: 10_000,
  },
});
