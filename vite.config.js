import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/DelugeCorp/",
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three")) return "vendor-three";
          if (id.includes("node_modules/recharts")) return "vendor-charts";
          if (id.includes("node_modules/leaflet") || id.includes("node_modules/react-leaflet") || id.includes("node_modules/topojson-client") || id.includes("node_modules/world-atlas")) return "vendor-geo";
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react/")) return "vendor-react";
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: [
        "**/.venv/**",
        "**/backend/**",
        "**/frontend_backup/**",
        "**/screenshots/**",
        "**/.git/**"
      ]
    }
  }
});
