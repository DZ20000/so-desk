import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
const projectRoot = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(projectRoot, "src", "renderer");
export default defineConfig({
  root: rendererRoot,
  base: "./",
  publicDir: false,
  plugins: [react()],
  build: {
    target: "chrome150",
    outDir: resolve(projectRoot, "dist", "renderer"),
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      input: {
        index: resolve(rendererRoot, "index.html"),
        approval: resolve(rendererRoot, "approval.html"),
      },
    },
  },
});
