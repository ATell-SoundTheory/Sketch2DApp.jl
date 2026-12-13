import { defineConfig } from "vite";

// `npm run dev` serves the front end with hot reload and forwards the WebSocket to a
// Julia server started with `serve(; port = 8765, launch = false,
// dev_origins = ["http://localhost:5173"])`.
export default defineConfig({
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { proxy: { "/ws": { target: "ws://127.0.0.1:8765", ws: true } } },
});
