import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fake = (name) => fileURLToPath(new URL(`./tests/fake/${name}.js`, import.meta.url));

// Only the Herdr app has these modules, so the tests get fakes for them.
export default defineConfig({
  resolve: {
    alias: { herdr: fake("herdr"), "gpui-kit": fake("gpui"), "gpui-base": fake("gpui") },
  },
  test: { include: ["tests/**/*.test.js"] },
});
