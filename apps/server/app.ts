import { Hono } from "@jsr/hono__hono"
import { serveStatic } from "@spy4x/server/static"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { fromFileUrl } from "@std/path"
import { ApiErrorCode } from "@api/errors.ts"
import { type AuthOptions, createAuth } from "./auth/routes.ts"
import { type CalDavRoutesOptions, createCaldavRoutes } from "./caldav/routes.ts"
import type { Config } from "./config.ts"
import { createPushRoutes, type PushRoutesOptions } from "./push/routes.ts"
import type { Push } from "./push/start.ts"
import { securityHeaders } from "@spy4x/server/http/security-headers"

/** Where the SPA build lands: `apps/web/dist`, next to this file's folder. */
export const DEFAULT_STATIC_ROOT = fromFileUrl(new URL("../web/dist", import.meta.url))

/** Where the SPA's task pages live: `/tasks/<encoded UID>`, as `taskPath` builds it. */
const TASK_PAGES = "/tasks/"

/** What `createApp` needs besides the configuration. */
export interface AppOptions {
  /** The folder with the built SPA. Defaults to `apps/web/dist`. */
  staticRoot?: string
  /** Test seams for sign-in, such as the clock. */
  auth?: AuthOptions
  /** Test seams for the CalDAV relay, such as the client. */
  caldav?: CalDavRoutesOptions
  /** Reminder notifications, or `null` (the default) on a server with no push keys. */
  push?: Push | null
  /** Test seams for the push routes, such as the DNS resolver. */
  pushRoutes?: PushRoutesOptions
}

/**
 * The server: `/health`, `/api` behind the owner's session, and the built SPA for every other path.
 * The configuration is loaded once at start and handed in here.
 */
export async function createApp(config: Config, options: AppOptions = {}): Promise<Hono> {
  const staticRoot = options.staticRoot ?? DEFAULT_STATIC_ROOT
  const app = new Hono()

  // No build yet (development runs Vite instead): the policy then allows no inline code.
  const shellHtml = await runtimeFileSystem.readText(`${staticRoot}/index.html`) ?? ``
  app.use(await securityHeaders({ shellHtml }))

  app.get("/health", (c) => c.json({ status: "ok" }))

  // Sign-in is the one API route open without a session. Everything registered after the guard,
  // the unknown-path 404 included, needs a valid session cookie, and a same-origin request for any
  // method but GET, HEAD and OPTIONS.
  const auth = createAuth(config, options.auth)
  app.route("/api/auth", auth.signInRoutes)
  app.use("/api/*", ...auth.guard)

  // Each lane owns one route module.
  app.route("/api/auth", auth.routes)
  app.route("/api/caldav", createCaldavRoutes(config, options.caldav))
  app.route("/api/push", createPushRoutes(options.push ?? null, options.pushRoutes))

  // An unknown API path is a JSON 404, never the SPA's HTML.
  app.all("/api/*", (c) => c.json({ code: ApiErrorCode.NotFound, message: "Not found" }, 404))

  app.get("*", async (c) => {
    const path = new URL(c.req.url).pathname
    const isAsset = path.startsWith("/assets/")
    // A task's address holds its UID, which is data and never names a file: an encoded slash in
    // it would make the file lookup refuse the whole address. The shell answers every one.
    const response = await serveStatic(path.startsWith(TASK_PAGES) ? "/index.html" : path, {
      root: staticRoot,
      // A missing built file is a 404, never the shell: a stale hashed URL must not be cached
      // as HTML. An encoded slash or backslash names no page either. Any other missing path is a
      // route the SPA owns.
      spaFallback: !isAsset && !/%2f|%5c/i.test(path),
      method: c.req.method,
      // Vite names built files by content hash, so they never change; everything else, the
      // shell page included, is checked on every load.
      cacheControl: isAsset ? "public, max-age=31536000, immutable" : "no-cache",
    })
    if (!response) return c.notFound()
    // Bun sends a streamed body in chunks and drops its Content-Length, so hand it the whole
    // file: every file of the SPA build is small. A HEAD answer has no body and keeps its length.
    return response.body ? new Response(await response.arrayBuffer(), response) : response
  })

  return app
}
