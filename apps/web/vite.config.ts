import { readdir, readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { build, defineConfig, type Plugin } from "vite"
import preact from "@preact/preset-vite"
import tailwindcss from "@tailwindcss/vite"
import { themeBootstrapScript } from "@spy4x/preact-signals/theme"
import {
  preactThemeCss,
  requireComponentCss,
  serviceWorker,
} from "@spy4x/preact-theme/vite"

/**
 * The preact-components packages import each other under JSR's npm name, which installs a second
 * copy beside the one `package.json` names. This bundles the named one.
 */
function onePreactComponentsCopy(): Plugin {
  return {
    name: "one-preact-components-copy",
    enforce: "pre",
    resolveId(source, importer) {
      const name = source.replace(/^@jsr\/spy4x__preact-/, "@spy4x/preact-")
      return name === source ? null : this.resolve(name, importer, { skipSelf: true })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    onePreactComponentsCopy(),
    preact(),
    preactThemeCss(),
    tailwindcss(),
    requireComponentCss(),
    // The worker imports a JSR module, so it is bundled into dist/sw.js after the app build.
    serviceWorker({
      entry: fileURLToPath(new URL("./src/sw.ts", import.meta.url)),
      build,
      readDir: async function* (path) {
        for (const entry of await readdir(path, { withFileTypes: true })) {
          yield {
            name: entry.name,
            isFile: entry.isFile(),
            isDirectory: entry.isDirectory(),
            isSymlink: entry.isSymbolicLink(),
          }
        }
      },
      readFile: (path) => readFile(path),
    }),
    {
      // Paints the stored (or system) light/dark choice before the first frame, so a dark reader
      // never sees a light flash. `index.html` cannot call the library, so the build injects it.
      name: "theme-bootstrap",
      transformIndexHtml: () => [{
        tag: "script",
        children: themeBootstrapScript(),
        injectTo: "head-prepend" as const,
      }],
    },
  ],
  // The version Settings shows. The release build sets `APP_VERSION` (the tag); without it the
  // build reads `development`.
  define: {
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION || "development"),
  },
  resolve: {
    alias: [
      {
        find: /^@ui\//,
        replacement: fileURLToPath(new URL("../../libs/ui/", import.meta.url)),
      },
    ],
  },
  server: {
    host: "0.0.0.0",
    // The API and the health check live on the app server (`bun run dev:server`).
    proxy: {
      "/api": "http://localhost:8080",
      "/health": "http://localhost:8080",
    },
    watch: {
      ignored: ["!../../libs/**"],
    },
  },
})
