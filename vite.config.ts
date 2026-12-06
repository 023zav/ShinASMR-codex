import { resolve } from "node:path";
import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

const cesiumSource = "node_modules/cesium/Build/Cesium";
const cesiumBaseUrl = "/ShinASMR-codex/cesium/";

export default defineConfig({
  // Served from a GitHub Pages project subpath (023zav.github.io/ShinASMR-codex/).
  base: "/ShinASMR-codex/",
  define: {
    CESIUM_BASE_URL: JSON.stringify(cesiumBaseUrl)
  },
  plugins: [
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/ThirdParty`, dest: "cesium" },
        { src: `${cesiumSource}/Workers`, dest: "cesium" },
        { src: `${cesiumSource}/Assets`, dest: "cesium" },
        { src: `${cesiumSource}/Widgets`, dest: "cesium" }
      ]
    })
  ],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        pilot: resolve(__dirname, "pilot.html")
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("node_modules/cesium") || id.includes("node_modules/@cesium")) {
            return "vendor-cesium";
          }
          if (id.includes("pixi.js")) return "vendor-pixi";

          return "vendor";
        }
      }
    }
  },
  server: {
    headers: {
      "Cache-Control": "no-store"
    }
  }
});
