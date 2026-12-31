import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

// MapLibre resolves its worker as ./maplibre-gl-worker.mjs next to the
// bundled JS, but Vite/Rolldown never emits that file, so GeoJSON tiling
// fails ("Worker failed to load") while raster tiles still render. Serve
// the worker from node_modules in dev and copy it into build/client on
// build; PassMap calls setWorkerUrl() for this path.
function maplibreWorkerPlugin(): Plugin {
  const root = dirname(fileURLToPath(import.meta.url));
  const workerSrc = join(root, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
  return {
    name: "maplibre-worker",
    configureServer(server) {
      server.middlewares.use("/maplibre-gl-worker.mjs", (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        res.end(readFileSync(workerSrc));
      });
    },
    closeBundle() {
      const destDir = join(root, "build", "client");
      mkdirSync(destDir, { recursive: true });
      writeFileSync(join(destDir, "maplibre-gl-worker.mjs"), readFileSync(workerSrc));
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), reactRouter(), maplibreWorkerPlugin()],
  resolve: {
    tsconfigPaths: true,
  },
});
