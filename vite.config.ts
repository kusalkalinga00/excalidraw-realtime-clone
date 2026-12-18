import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// R2 large-image storage is opt-in: it needs R2 enabled on the Cloudflare
// account. Set ENABLE_R2=1 to build/dev with the ROOM_FILES bucket binding.
const enableR2 = process.env.ENABLE_R2 === "1";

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
    cloudflare(enableR2 ? { configPath: "./wrangler.r2.json" } : {}),
  ],
});
