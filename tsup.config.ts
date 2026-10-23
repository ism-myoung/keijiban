import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli/index.ts" },
  outDir: "dist",
  format: ["esm"],
  platform: "node",
  target: "node22",
  clean: false, // dist/web is produced by vite first
  sourcemap: true,
  banner: { js: "#!/usr/bin/env node" },
  external: ["node:sqlite"],
});
