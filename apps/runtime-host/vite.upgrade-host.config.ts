import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const projectRoot = dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  build: {
    target: "node24", outDir: resolve(projectRoot, "dist", "upgrade-host"), emptyOutDir: true, sourcemap: true, minify: false,
    lib: { entry: resolve(projectRoot, "src", "upgrade-host.ts"), formats: ["cjs"], fileName: () => "upgrade-host" },
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map(name => "node:" + name)],
      output: { entryFileNames: "upgrade-host.cjs" },
    },
  },
});
