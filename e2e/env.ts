import { type AddressInfo, createServer } from "node:net"

/**
 * The port the app under test listens on: `E2E_PORT`, or a free one picked here. Playwright loads
 * this file in its main process first and starts the server and the test workers after, so the
 * port it picks goes to all of them through `E2E_PORT`. Each run gets its own server, never one
 * left on 8080 by another checkout, and two runs fit on one machine.
 */
async function appPort(): Promise<number> {
  const set = process.env.E2E_PORT
  if (set) return Number(set)
  const listener = createServer()
  await new Promise<void>((resolve) => listener.listen(0, resolve))
  const { port } = listener.address() as AddressInfo
  await new Promise((resolve) => listener.close(resolve))
  process.env.E2E_PORT = String(port)
  return port
}

/** The port the app under test listens on. */
export const APP_PORT = await appPort()

/** Where the app under test listens. */
export const APP_URL = `http://localhost:${APP_PORT}`

/**
 * The data folder of the server under test, named after its port, so a folder a killed run left
 * behind is never read as this run's. `e2e/server.ts` empties it at start and removes it at stop.
 */
export const DATA_DIR = `data/e2e-${APP_PORT}`

/** Where Radicale listens: `bun run radicale:up` locally, a service container in CI. */
export const RADICALE_URL = process.env.RADICALE_URL ?? `http://localhost:5232`

/** The account on Radicale. Radicale in `infra/compose.dev.yml` accepts any user and password. */
export const CALDAV_USERNAME = `e2e`
export const CALDAV_PASSWORD = `e2e-not-a-real-password`

/** The owner password the e2e server accepts. A fixed test value, not a credential. */
export const OWNER_PASSWORD = `e2e-owner-password`

const AUTH_PEPPER = `e2e-pepper-e2e-pepper-e2e-pepper`

/**
 * `OWNER_PASSWORD` hashed with `AUTH_PEPPER` at 100,000 iterations, the lowest the hasher accepts, so
 * each e2e sign-in stays fast. `bun run password:hash` uses the hasher's default of 600,000.
 */
const OWNER_PASSWORD_HASH =
  `pbkdf2-sha256$100000$9342ac26ee1f7b80734af4653441a507$0461fea3b8bade3d56455fbb9e7aa8ca6778f38f87370233e158da4de9f6843b`

/**
 * The environment the server under test starts with: the seven variables it requires, plus its
 * port and data folder for `e2e/server.ts`. The values are fixed test values, not credentials.
 * `e2e/server.ts` adds the push variables, with keys it makes at each start.
 */
export function serverEnv(): Record<string, string> {
  return {
    E2E_PORT: String(APP_PORT),
    DATA_DIR,
    PUBLIC_URL: APP_URL,
    CALDAV_URL: RADICALE_URL,
    CALDAV_USERNAME,
    CALDAV_PASSWORD,
    OWNER_PASSWORD_HASH: OWNER_PASSWORD_HASH,
    AUTH_PEPPER: AUTH_PEPPER,
    SESSION_SECRET: `e2e-secret-e2e-secret-e2e-secret`,
  }
}
