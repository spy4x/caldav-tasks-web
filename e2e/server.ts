/**
 * Starts the server under test with reminder notifications configured: the `webServer` command of
 * `playwright.config.ts`.
 *
 * No key pair is committed. Each start makes its own VAPID keys and empties the data folder it is
 * given (`DATA_DIR`, inside `data` because that is the one folder the server may write), then runs
 * the server the way `deno task start` does, on the port it is given (`E2E_PORT`), with the keys on
 * top of the environment Playwright gave it. When Playwright stops it, it stops the server and
 * removes the folder.
 *
 * @module
 */
import { generateVapidKeyPair } from "@spy4x/integrations/push"
import { vapidEnvLines } from "../infra/scripts/vapid-keys-create.ts"

function required(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`${name} is not set: start this server through playwright.config.ts`)
  return value
}

const port = required(`E2E_PORT`)
const folder = required(`DATA_DIR`)

await Deno.remove(folder, { recursive: true }).catch((error) => {
  if (!(error instanceof Deno.errors.NotFound)) throw error
})
await Deno.mkdir(folder, { recursive: true })
const keys = Object.fromEntries(
  vapidEnvLines(await generateVapidKeyPair(), `mailto:e2e@example.com`).map((line) => {
    const at = line.indexOf(`=`)
    return [line.slice(0, at), line.slice(at + 1)]
  }),
)

// `deno task start` with the port as the one change; that task fixes it at 8080.
const server = new Deno.Command(`deno`, {
  args: [
    `serve`,
    `--allow-net`,
    `--allow-env`,
    `--allow-read=apps/web/dist,data`,
    `--allow-write=data`,
    `--port`,
    port,
    `apps/server/+main.ts`,
  ],
  env: { ...keys, REMINDER_TIME_ZONE: `UTC` },
  stdin: `null`,
}).spawn()

for (const signal of [`SIGTERM`, `SIGINT`] as const) {
  Deno.addSignalListener(signal, () => {
    try {
      server.kill(`SIGTERM`)
    } catch {
      // It has stopped already.
    }
  })
}

const { code } = await server.status
await Deno.remove(folder, { recursive: true })
Deno.exit(code)
