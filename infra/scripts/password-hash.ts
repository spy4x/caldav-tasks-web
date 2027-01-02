/**
 * Prints the `OWNER_PASSWORD_HASH` for a password: `bun run password:hash`.
 *
 * The pepper comes from `AUTH_PEPPER` in the environment or `.env`, and must be the one the server
 * runs with. The password is read from standard input, never from an argument, so it stays out of
 * the shell history and the process list. At a terminal it is typed without echo; otherwise the
 * whole input is the password, without one trailing line break:
 *
 * ```sh
 * bun run password:hash                     # type it, then Enter
 * printf %s "$PASSWORD" | bun run password:hash
 * ```
 *
 * @module
 */
import {
  exitProcess,
  processEnv,
  processStdin,
  writeStderr,
} from "@spy4x/platform/server/process"
import { createPasswordHasher } from "@spy4x/server/sign-in"

/** The password in piped input: everything but one trailing `\n` or `\r\n`. */
export function passwordFromInput(text: string): string {
  return text.replace(/\r?\n$/, "")
}

/** The hash the server checks `password` against, under `pepper`. */
export function hashPassword(password: string, pepper: string): Promise<string> {
  return createPasswordHasher({ pepper }).hash(password)
}

/**
 * Removes the last character from UTF-8 `bytes`, however many bytes it takes: the continuation
 * bytes (`10xxxxxx`) and the byte that starts it. Backspace calls it.
 */
export function eraseLastCharacter(bytes: number[]): void {
  while (bytes.length > 0 && (bytes[bytes.length - 1] & 0xc0) === 0x80) bytes.pop()
  bytes.pop()
}

/** Reads one line from the terminal without echoing it. Returns `null` on Ctrl-C or Ctrl-D. */
async function readHidden(): Promise<string | null> {
  // Echo goes off before the prompt shows: a key typed as soon as the prompt appears is not shown.
  processStdin.setRaw(true)
  const bytes: number[] = []
  const buffer = new Uint8Array(64)
  try {
    writeStderr("Password (not shown): ")
    while (true) {
      const read = await processStdin.read(buffer)
      if (read === null) return null
      for (const byte of buffer.subarray(0, read)) {
        if (byte === 0x03 || byte === 0x04) return null
        if (byte === 0x0d || byte === 0x0a) return new TextDecoder().decode(new Uint8Array(bytes))
        if (byte === 0x7f || byte === 0x08) eraseLastCharacter(bytes)
        else bytes.push(byte)
      }
    }
  } finally {
    buffer.fill(0)
    processStdin.setRaw(false)
    writeStderr("\n")
  }
}

async function main(): Promise<number> {
  const pepper = processEnv.get("AUTH_PEPPER") ?? ""
  if (pepper.length < 32) {
    console.error(
      "Set AUTH_PEPPER (at least 32 characters) in the environment (or .env in a clone) first.",
    )
    return 1
  }
  const password = processStdin.isTerminal()
    ? await readHidden()
    : passwordFromInput(await processStdin.text())
  if (!password) {
    console.error("No password given.")
    return 1
  }
  try {
    console.log(await hashPassword(password, pepper))
  } catch (error) {
    // The hasher's errors name the rule broken, never the password.
    console.error(error instanceof Error ? error.message : "Cannot hash this password.")
    return 1
  }
  return 0
}

if (import.meta.main) exitProcess(await main())
