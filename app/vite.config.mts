import path from "path";
import { fileURLToPath } from "url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, "..");

export default defineConfig({
  root,
  plugins: [react()],
  define: { global: "globalThis" },
  build: { outDir: path.join(root, "dist"), emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    fs: { allow: [repo] },
    // Local stand-in for the Vercel functions: npm run dev:api
    proxy: { "/api": "http://localhost:8787" },
  },
});
