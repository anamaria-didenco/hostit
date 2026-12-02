import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  // Compile JSX as the app's build does (@vitejs/plugin-react), so a test can
  // render a component.
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    include: ["server/**/*.test.ts", "server/**/*.spec.ts"],
    // No test may reach a real NowBookIt server (fetch, http and https all
    // throw for *.nowbookit.com). See server/nbiGuard.test.ts.
    setupFiles: ["server/test/blockRealNbi.ts"],
  },
});
