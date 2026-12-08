import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5174,
    strictPort: true,
    allowedHosts: ["majorazo.se", "www.majorazo.se"],
    proxy: {
      "/api": "http://127.0.0.1:5175",
    },
  },
});
