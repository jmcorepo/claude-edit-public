import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The API server the dev proxy talks to. The editor normally runs on 4321;
// set API_PORT to point a dev server at another one.
const api = `http://localhost:${process.env.API_PORT ?? 4321}`
const lib = path.resolve(import.meta.dirname, "../../lib")

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // The timeline maths is shared with the tools and the renderer, so what plays is what renders.
      "@lib": lib,
    },
  },
  server: {
    fs: { allow: [import.meta.dirname, lib] },
    proxy: Object.fromEntries(
      ["/api", "/media", "/sfx", "/files", "/llms.txt"].map((p) => [
        p,
        {
          target: api,
          changeOrigin: true,
          // The server refuses writes whose Origin is another host; from its side the page is on its own port.
          configure: (proxy) => proxy.on("proxyReq", (req) => req.getHeader("origin") && req.setHeader("origin", api)),
        },
      ]),
    ),
  },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 900 },
})
