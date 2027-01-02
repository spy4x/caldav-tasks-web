import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { fromFileUrl } from "@std/path"
import { generateVapidKeyPair } from "@spy4x/integrations/push"
import { vapidEnvLines } from "../../infra/scripts/vapid-keys-create.ts"
import { PUSH_VARIABLES } from "./config.ts"
import { TEST_CONFIG } from "./test-config.ts"

const MAIN = fromFileUrl(new URL("./+main.ts", import.meta.url))

/**
 * Runs the server entry on a free port with `env` on top of this process's environment. A server
 * that starts never ends by itself, so it is stopped with SIGTERM once `stop` is true of its
 * output, or killed after 30 seconds.
 */
async function runEntry(
  env: Record<string, string>,
  stop: (stdout: string, stderr: string) => boolean,
) {
  const child = spawn(process.execPath, [MAIN, "0"], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const deadline = setTimeout(() => child.kill("SIGKILL"), 30_000)
  let stdout = ""
  let stderr = ""
  let stopped = false
  const check = () => {
    if (!stopped && stop(stdout, stderr)) {
      stopped = true
      child.kill("SIGTERM")
    }
  }
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk
    check()
  })
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk
    check()
  })
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve))
  clearTimeout(deadline)
  return { code, stdout, stderr, lines: stderr.split("\n").filter((line) => line) }
}

/** Runs the server entry with the given variables set; a blank value counts as unset. */
function runMain(env: Record<string, string>) {
  const blank = Object.fromEntries(
    [...Object.keys(TEST_CONFIG), ...PUSH_VARIABLES].map((name) => [name, ""]),
  )
  return runEntry({ ...blank, ...env }, (stdout) => stdout.includes("Listening on "))
}

test("exits 1 and names each missing variable when none is set", async () => {
  const { code, stderr } = await runMain({})
  expect(code).toBe(1)
  for (const name of Object.keys(TEST_CONFIG)) expect(stderr).toContain(name)
})

test("exits 1 and names only CALDAV_PASSWORD when it alone is missing", async () => {
  const { code, stderr } = await runMain({ ...TEST_CONFIG, CALDAV_PASSWORD: "" })
  expect(code).toBe(1)
  expect(stderr).toContain("CALDAV_PASSWORD")
  expect(stderr).not.toContain("CALDAV_USERNAME")
})

test("serves until it is stopped when every variable is set", async () => {
  const { code, stderr } = await runMain({ ...TEST_CONFIG })
  expect(stderr).not.toContain("Cannot start")
  expect(code).toBe(143)
})

test("exits 1 and names the missing push variables when only some are set", async () => {
  const { code, stderr } = await runMain({
    ...TEST_CONFIG,
    VAPID_SUBJECT: "mailto:owner@example.com",
    DATA_DIR: "/data-of-the-test",
  })
  expect(code).toBe(1)
  expect(stderr).toContain("Cannot start")
  for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "REMINDER_TIME_ZONE"]) {
    expect(stderr).toContain(name)
  }
  expect(stderr).not.toContain("VAPID_SUBJECT")
  expect(stderr).not.toContain("owner@example.com")
  expect(stderr).not.toContain("data-of-the-test")
})

/**
 * Starts the entry with the whole push group set: throwaway keys, `dataDir` as the data folder and
 * a CalDAV address nothing listens on. It is stopped at the first line the reminder runner logs,
 * or, with notifications off, once it listens.
 */
async function runWithPush(dataDir: string) {
  const keys = Object.fromEntries(
    vapidEnvLines(await generateVapidKeyPair(), "mailto:owner@example.com")
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  )
  return await runEntry(
    {
      ...TEST_CONFIG,
      ...keys,
      CALDAV_URL: "http://127.0.0.1:1",
      DATA_DIR: dataDir,
      REMINDER_TIME_ZONE: "UTC",
    },
    (stdout, stderr) =>
      /reminders: .*\n/.test(stderr) ||
      (stdout.includes("Listening on ") && stderr.includes("notifications are off")),
  )
}

/** A new empty folder for one test. */
const tempDir = () => mkdtemp(join(tmpdir(), "caldav-tasks-"))

test("starts the reminder runner, which reads the tasks at once, when the push group is set", async () => {
  const dataDir = await tempDir()
  try {
    const { code, stderr } = await runWithPush(dataDir)
    // A stop lets the tick in flight finish, then leaves cleanly.
    expect(code).toBe(0)
    expect(stderr).toContain("reminders: list-tasks failed: discover failed: Network")
    expect(stderr).not.toContain("notifications are off")
  } finally {
    await rm(dataDir, { recursive: true })
  }
})

test("starts with notifications off and one line when push.json is damaged", async () => {
  const dataDir = await tempDir()
  const file = `${dataDir}/push.json`
  await writeFile(file, "{ not json")
  try {
    const { code, lines } = await runWithPush(dataDir)
    expect(lines).toEqual([
      "push: notifications are off: push.json cannot be used (corrupt); it was left as it is",
    ])
    expect(code).toBe(143)
    expect(await readFile(file, "utf8")).toBe("{ not json")
  } finally {
    await rm(dataDir, { recursive: true })
  }
})

test("starts with notifications off and one line when the data folder cannot be used", async () => {
  const dataDir = await tempDir()
  // A folder under a file, which no user can create, root included.
  await writeFile(join(dataDir, "file"), "")
  try {
    const { code, lines } = await runWithPush(join(dataDir, "file", "data"))
    expect(lines).toEqual([
      "push: notifications are off: DATA_DIR cannot be read and written (ENOTDIR)",
    ])
    expect(code).toBe(143)
  } finally {
    await rm(dataDir, { recursive: true })
  }
})
