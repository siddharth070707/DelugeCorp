import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/DelugeCorp/",
  plugins: [react()],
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
