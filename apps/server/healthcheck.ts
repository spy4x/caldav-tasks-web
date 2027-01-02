import { runHealthcheck } from "@spy4x/server/healthcheck"

// The container's health check must reach the local server even when a proxy is configured.
process.env.NO_PROXY = "127.0.0.1,localhost"
process.env.no_proxy = "127.0.0.1,localhost"
await runHealthcheck({ port: 8080, path: "/health" })
