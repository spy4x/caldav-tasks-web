/**
 * Runs the image's commands the way `docker run` does: as executables, from a folder
 * that is not the repository, so a command that leans on the working directory fails here too.
 */
import { spawn } from "node:child_process"
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import { createPasswordHasher } from "@spy4x/server/sign-in"
import { vapidPublicKey } from "@spy4x/integrations/push"
import { vapidKeysFromText } from "../../apps/server/push/keys.ts"

const PEPPER = "test-pepper-test-pepper-test-pepper"
const PASSWORD = "correct horse battery"

interface Run {
  code: number | null
  stdout: string
  stderr: string
  /** What the command left in its working folder. */
  files: string[]
}

/**
 * Runs `command` from an empty folder, with `input` piped in when given (no input otherwise, so a
 * command that exits before reading cannot break the pipe), and removes the folder after.
 */
async function run(
  command: string,
  args: string[],
  input?: string,
  env: Record<string, string> = { AUTH_PEPPER: PEPPER },
): Promise<Run> {
  const cwd = await mkdtemp(join(tmpdir(), "caldav-tasks-"))
  try {
    const child = spawn(fileURLToPath(new URL(command, import.meta.url)), args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: [input === undefined ? `ignore` : `pipe`, `pipe`, `pipe`],
    })
    child.stdin?.end(input)
    let stdout = ``
    let stderr = ``
    child.stdout!.setEncoding(`utf8`).on(`data`, (chunk) => stdout += chunk)
    child.stderr!.setEncoding(`utf8`).on(`data`, (chunk) => stderr += chunk)
    const code = await new Promise<number | null>((resolve) => child.on(`close`, resolve))
    return { code, stdout, stderr, files: await readdir(cwd) }
  } finally {
    await rm(cwd, { recursive: true })
  }
}

test(`hash-password prints a hash of the piped password and never the password`, async () => {
  const result = await run(`./hash-password`, [], `${PASSWORD}\n`)
  expect(result.code).toBe(0)
  expect(result.files).toEqual([])
  const lines = result.stdout.trimEnd().split(`\n`)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(/^pbkdf2-sha256\$/)
  const hasher = createPasswordHasher({ pepper: PEPPER })
  expect((await hasher.verify(PASSWORD, lines[0])).valid).toBe(true)
  expect(`${result.stdout}${result.stderr}`).not.toContain(`horse`)
})

test(`hash-password refuses a password given as an argument without repeating it`, async () => {
  const result = await run(`./hash-password`, [PASSWORD])
  expect(result.code).toBe(2)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(`takes no arguments`)
  expect(result.stderr).not.toContain(`horse`)
})

test(`hash-password without AUTH_PEPPER says to set it in the environment`, async () => {
  // A Docker user has no .env file the command reads: the environment comes first.
  const result = await run(`./hash-password`, [], `${PASSWORD}\n`, { AUTH_PEPPER: `` })
  expect(result.code).toBe(1)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(
    `Set AUTH_PEPPER (at least 32 characters) in the environment (or .env in a clone) first.`,
  )
})

test(`vapid-keys prints the three lines the server reads back and writes nothing`, async () => {
  const result = await run(`./vapid-keys`, [`mailto:me@example.com`])
  expect(result.code).toBe(0)
  expect(result.files).toEqual([])
  const lines = result.stdout.trimEnd().split(`\n`)
  expect(lines.map((line) => line.split(`=`)[0])).toEqual([
    `VAPID_PUBLIC_KEY`,
    `VAPID_PRIVATE_KEY`,
    `VAPID_SUBJECT`,
  ])
  const value = (index: number) => lines[index].slice(lines[index].indexOf(`=`) + 1)
  expect(value(2)).toBe(`mailto:me@example.com`)
  const keys = await vapidKeysFromText(value(0), value(1))
  expect(await vapidPublicKey(keys)).toBe(value(0))
})

test(`vapid-keys refuses a missing contact`, async () => {
  const result = await run(`./vapid-keys`, [])
  expect(result.code).toBe(1)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(`mailto:`)
})

/**
 * The health check's port is fixed at 8080, which this machine may or may not be using, so the
 * script runs from a copy of the image's folders with a stand-in health check that exits 7.
 */
test(`deno eval exits with the health check's code and never evaluates its text`, async () => {
  const app = await mkdtemp(join(tmpdir(), `caldav-tasks-image-`))
  try {
    await mkdir(join(app, `infra/image`), { recursive: true })
    await mkdir(join(app, `apps/server`), { recursive: true })
    await copyFile(new URL(`./deno`, import.meta.url), join(app, `infra/image/deno`))
    await writeFile(
      join(app, `apps/server/healthcheck.js`),
      `if (process.argv.length > 2) process.exit(8); process.exit(7)\n`,
    )
    const text = `require("node:fs").writeFileSync("evaluated", ""); process.exit(0)`
    const result = await run(join(app, `infra/image/deno`), [`eval`, text])
    expect(result).toEqual({ code: 7, stdout: ``, stderr: ``, files: [] })
  } finally {
    await rm(app, { recursive: true })
  }
})

test.each([[[]], [[`run`, `server.ts`]], [[`serve`]]])(
  `deno %j says the image runs on Bun and exits 127`,
  async (args) => {
    const result = await run(`./deno`, args)
    expect(result.code).toBe(127)
    expect(result.stdout).toBe(``)
    expect(result.stderr).toBe(
      `This image runs on Bun now, not Deno: remove your custom command and use the image's own.\n`,
    )
  },
)
