import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
const projectRoot = dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  build: {
    target: "node24", outDir: resolve(projectRoot, "dist", "upgrade-worker"), emptyOutDir: true, sourcemap: true, minify: false,
    lib: { entry: resolve(projectRoot, "src", "upgrade-worker.mjs"), formats: ["cjs"], fileName: () => "upgrade-worker" },
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map(name => "node:" + name)],
      output: { entryFileNames: "upgrade-worker.cjs" },
    },
  },
});
