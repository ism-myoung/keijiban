import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [svelte()],
  build: {
    outDir: fileURLToPath(new URL("../dist/web", import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    // keijiban web rejects foreign Host/Origin headers, so rewrite both for the dev proxy.
    proxy: { "/api": { target: "http://127.0.0.1:8666", changeOrigin: true, headers: { origin: "http://127.0.0.1:8666" } } },
  },
});
