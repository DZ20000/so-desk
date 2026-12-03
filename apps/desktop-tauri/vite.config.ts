import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
const projectRoot = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(projectRoot, "..", "..");

/**
 * The V2 renderer reads its per-document style nonce from this meta element. Tauri replaces the
 * token with a fresh random nonce for every served document and appends it to style-src, which
 * also turns the configured 'unsafe-inline' off for that document. The standalone approval
 * document uses its own renderer and is not part of this React application nonce contract.
 */
function styleNonceMeta(): Plugin {
  return {
    name: "sovereign-style-nonce-meta",
    transformIndexHtml: {
      order: "pre",
      handler(html, context) {
        if (!context.filename.endsWith("index.html")) return html;
        return html.replace("<title>", '<meta property="csp-nonce" nonce="__TAURI_STYLE_NONCE__" />\n    <title>');
      },
    },
  };
}

export default defineConfig(() => {
  return {
    root: projectRoot,
    base: "./",
    clearScreen: false,
    plugins: [react(), styleNonceMeta()],
    server: {
      host: "127.0.0.1",
      port: 1430,
      strictPort: true,
      fs: {
        allow: [workspaceRoot],
      },
    },
    build: {
      target: "es2022",
      outDir: resolve(projectRoot, "dist"),
      emptyOutDir: true,
      sourcemap: true,
      minify: false,
      rollupOptions: {
        input: {
          main: resolve(projectRoot, "index.html"),
          approval: resolve(projectRoot, "approval.html"),
        },
      },
    },
  };
});
