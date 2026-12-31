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
// The worker ends with `//# sourceMappingURL=maplibre-gl-worker.mjs.map`,
// so the .map must be served/copied too — otherwise the browser fetches
// the SPA fallback (index.html) for it and reports a source-map
// JSON.parse error. The .mjs prefix also matches .mjs.map requests
// in Connect, so the handler branches on the suffix.
function maplibreWorkerPlugin(): Plugin {
  const root = dirname(fileURLToPath(import.meta.url));
  const workerSrc = join(root, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
  return {
    name: "maplibre-worker",
    configureServer(server) {
      server.middlewares.use("/maplibre-gl-worker.mjs", (req, res) => {
        const isMap = req.url?.endsWith(".map");
        res.writeHead(200, {
          "Content-Type": isMap ? "application/json" : "text/javascript",
        });
        res.end(readFileSync(isMap ? workerSrc + ".map" : workerSrc));
      });
    },
    closeBundle() {
      const destDir = join(root, "build", "client");
      mkdirSync(destDir, { recursive: true });
      writeFileSync(join(destDir, "maplibre-gl-worker.mjs"), readFileSync(workerSrc));
      writeFileSync(join(destDir, "maplibre-gl-worker.mjs.map"), readFileSync(workerSrc + ".map"));
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), reactRouter(), maplibreWorkerPlugin()],
  resolve: {
    tsconfigPaths: true,
  },
});
