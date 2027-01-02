/**
 * Starts the server under test with reminder notifications configured: the `webServer` command of
 * `playwright.config.ts`.
 *
 * No key pair is committed. Each start makes its own VAPID keys and empties the data folder it is
 * given (`DATA_DIR`, inside `data` because that is the one folder the server may write), then runs
 * the server the way `bun run start` does, on the port it is given (`E2E_PORT`), with the keys on
 * top of the environment Playwright gave it. When Playwright stops it, it stops the server and
 * removes the folder.
 *
 * @module
 */
import { spawn } from "node:child_process"
import { mkdir, rm } from "node:fs/promises"
import { generateVapidKeyPair } from "@spy4x/integrations/push"
import { vapidEnvLines } from "../infra/scripts/vapid-keys-create.ts"

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: start this server through playwright.config.ts`)
  return value
}

const port = required(`E2E_PORT`)
const folder = required(`DATA_DIR`)

await rm(folder, { recursive: true, force: true })
await mkdir(folder, { recursive: true })
const keys = Object.fromEntries(
  vapidEnvLines(await generateVapidKeyPair(), `mailto:e2e@example.com`).map((line) => {
    const at = line.indexOf(`=`)
    return [line.slice(0, at), line.slice(at + 1)]
  }),
)

// `bun run start` with the port as the one change; without one the server takes 8080.
const server = spawn(process.execPath, [`apps/server/+main.ts`, port], {
  env: { ...process.env, ...keys, REMINDER_TIME_ZONE: `UTC` },
  stdio: [`ignore`, `inherit`, `inherit`],
})

for (const signal of [`SIGTERM`, `SIGINT`] as const) {
  process.on(signal, () => server.kill(`SIGTERM`))
}

const code = await new Promise<number | null>((resolve) => server.on(`close`, resolve))
await rm(folder, { recursive: true })
process.exit(code ?? 1)
