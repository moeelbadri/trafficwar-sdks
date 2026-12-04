import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/home.ts"],
    clearMocks: true,
    restoreMocks: true,
  },
});
