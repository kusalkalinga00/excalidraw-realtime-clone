import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Both optional features are opt-in and can be combined:
// - ENABLE_R2=1 selects wrangler.r2.json (ROOM_FILES bucket binding).
// - ENABLE_ACCOUNTS=1 selects wrangler.accounts.json (DB D1 binding).
// - Both flags select wrangler.accounts.r2.json (D1 + R2).
// The installed Cloudflare Vite plugin only accepts a configPath (no inline
// programmatic config merge), so each feature combination has its own wrangler
// config.
const enableR2 = process.env.ENABLE_R2 === "1";
const enableAccounts = process.env.ENABLE_ACCOUNTS === "1";
const configPath =
  enableAccounts && enableR2
    ? "./wrangler.accounts.r2.json"
    : enableAccounts
      ? "./wrangler.accounts.json"
      : enableR2
        ? "./wrangler.r2.json"
        : undefined;

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src/react-app"),
    },
  },
  server: {
    // Let the Worker own /api/* CORS (including OPTIONS preflight) in dev.
    cors: false,
  },
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "src/react-app/routes",
      generatedRouteTree: "src/react-app/routeTree.gen.ts",
    }),
    react(),
    tailwindcss(),
    cloudflare(configPath ? { configPath } : {}),
  ],
});
