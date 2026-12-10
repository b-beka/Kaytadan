import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";

const PUBLIC_FILES = ["/", "/manifest.webmanifest", "/icon.svg", "/icon-96.png", "/icon-192.png", "/icon-512.png", "/icon-maskable-192.png", "/icon-maskable-512.png"];

/** Writes sw.js with this build's version and the list of files to keep offline. */
function serviceWorker(): Plugin {
  return {
    name: "kaytadan-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      // big optional parts (Excel, Anki, PDF and Word readers) are cached on first use instead
      const assets = Object.keys(bundle)
        .filter((f) => {
          const c = bundle[f];
          const source = c.type === "chunk" ? (c.facadeModuleId ?? "") : "";
          return !f.endsWith(".map") && !/xlsx|sql-wasm|pdf|mammoth/.test(f + source);
        })
        .map((f) => `/${f}`);
      const template = readFileSync(fileURLToPath(new URL("./src/sw.template.js", import.meta.url)), "utf8");
      const source = template
        .replaceAll("__VERSION__", Date.now().toString(36))
        .replaceAll("__PRECACHE__", JSON.stringify([...PUBLIC_FILES, ...assets]));
      if (source.includes("__VERSION__") || source.includes("__PRECACHE__") || !/const PRECACHE = \[/.test(source)) {
        this.error("service worker template was not filled in");
      }
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  // During development the API runs separately (pnpm server:dev) on port 3000
  // the server compares the page address with Host, so the proxy must not change it
  server: { port: 5173, host: true, proxy: { "/api": { target: process.env.API_PROXY ?? "http://127.0.0.1:3000", changeOrigin: false } } },
  preview: { port: 4173, host: true },
});
