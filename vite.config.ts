import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// Both optional features are opt-in:
// - ENABLE_R2=1 selects wrangler.r2.json (ROOM_FILES bucket binding).
// - ENABLE_ACCOUNTS=1 selects wrangler.accounts.json (DB D1 binding).
// The installed Cloudflare Vite plugin only accepts a configPath (no inline
// programmatic config merge), so each feature has its own wrangler config.
const enableR2 = process.env.ENABLE_R2 === "1";
const enableAccounts = process.env.ENABLE_ACCOUNTS === "1";
const configPath = enableAccounts
  ? "./wrangler.accounts.json"
  : enableR2
    ? "./wrangler.r2.json"
    : undefined;

export default defineConfig({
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
    cloudflare(configPath ? { configPath } : {}),
  ],
});
