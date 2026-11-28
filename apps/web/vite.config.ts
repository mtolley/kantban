import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs separately (pnpm --filter @kantban/server start); the page reaches it through this proxy.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/v1": { target: process.env.KANTBAN_API ?? "http://localhost:8080", changeOrigin: true } } },
  build: { outDir: "dist", sourcemap: false },
});
