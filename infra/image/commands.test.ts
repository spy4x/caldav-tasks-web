/// <reference lib="deno.ns" />
/**
 * Runs the image's two setup commands the way `docker run` does: as executables, from a folder
 * that is not the repository, so a command that leans on the working directory fails here too.
 */
import { expect } from "@std/expect"
import { createPasswordHasher } from "@spy4x/server/sign-in"
import { vapidPublicKey } from "@spy4x/integrations/push"
import { vapidKeysFromText } from "../../apps/server/push/keys.ts"

const PEPPER = "test-pepper-test-pepper-test-pepper"
const PASSWORD = "correct horse battery"

interface Run {
  code: number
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
  const cwd = await Deno.makeTempDir()
  try {
    const child = new Deno.Command(new URL(command, import.meta.url).pathname, {
      args,
      cwd,
      env,
      stdin: input === undefined ? `null` : `piped`,
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    if (input !== undefined) {
      const writer = child.stdin.getWriter()
      await writer.write(new TextEncoder().encode(input))
      await writer.close()
    }
    const { code, stdout, stderr } = await child.output()
    const files = await Array.fromAsync(Deno.readDir(cwd), (entry) => entry.name)
    const text = new TextDecoder()
    return { code, stdout: text.decode(stdout), stderr: text.decode(stderr), files }
  } finally {
    await Deno.remove(cwd, { recursive: true })
  }
}

Deno.test(`hash-password prints a hash of the piped password and never the password`, async () => {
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

Deno.test(`hash-password refuses a password given as an argument without repeating it`, async () => {
  const result = await run(`./hash-password`, [PASSWORD])
  expect(result.code).toBe(2)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(`takes no arguments`)
  expect(result.stderr).not.toContain(`horse`)
})

Deno.test(`hash-password without AUTH_PEPPER says to set it in the environment`, async () => {
  // A Docker user has no .env file the command reads: the environment comes first.
  const result = await run(`./hash-password`, [], `${PASSWORD}\n`, { AUTH_PEPPER: `` })
  expect(result.code).toBe(1)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(
    `Set AUTH_PEPPER (at least 32 characters) in the environment (or .env in a clone) first.`,
  )
})

Deno.test(`vapid-keys prints the three lines the server reads back and writes nothing`, async () => {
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

Deno.test(`vapid-keys refuses a missing contact`, async () => {
  const result = await run(`./vapid-keys`, [])
  expect(result.code).toBe(1)
  expect(result.stdout).toBe(``)
  expect(result.stderr).toContain(`mailto:`)
})
