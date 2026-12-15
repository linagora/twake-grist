import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Twake bar, one script that Grist loads on all its pages (GRIST_INCLUDE_CUSTOM_SCRIPT_URL)
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "../ext/assets",
    emptyOutDir: false,
    lib: { entry: "src/bar.tsx", formats: ["iife"], name: "TwakeGristBar", fileName: () => "bar.js" },
    cssCodeSplit: false,
  },
});
