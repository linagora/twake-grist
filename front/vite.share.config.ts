import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The share dialog, the page of the intent SHARE (/twake-ui/share/)
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "../ext/assets",
    emptyOutDir: false,
    lib: { entry: "src/share/share.tsx", formats: ["iife"], name: "TwakeGristShare", fileName: () => "share.js" },
    cssCodeSplit: false,
  },
});
