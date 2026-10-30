import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

export default defineConfig({
  plugins: [react()],
  // During development the API runs separately (pnpm server:dev) on port 3000
  server: { port: 5173, host: true, proxy: { "/api": "http://127.0.0.1:3000" } },
  preview: { port: 4173, host: true },
});
