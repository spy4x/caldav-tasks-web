import { expect, test } from "vitest"
import { checkPushState, createPushStore, PUSH_FILE, PushStateError } from "./start.ts"
import { memoryFileSystem } from "./testing.ts"

test("the start check passes on a usable data folder and leaves no file behind", async () => {
  const fs = memoryFileSystem()
  await checkPushState(fs, "/data/", createPushStore(fs, "/data/"))
  expect([...fs.files.keys()]).toEqual([])
})

test("the start check refuses a data folder that takes no new file, naming the error's class and no path", async () => {
  const fs = memoryFileSystem()
  fs.writeText = (path) => {
    const error = new Error(`open '${path}'`)
    error.name = "PermissionDenied"
    return Promise.reject(error)
  }
  const check = checkPushState(fs, "/data", createPushStore(fs, "/data"))
  await expect(check).rejects.toThrow(PushStateError)
  await expect(check).rejects.toThrow(/^DATA_DIR cannot be read and written \(PermissionDenied\)$/)
})

test("the start check calls a system refusal PermissionDenied, whatever its class", async () => {
  const fs = memoryFileSystem()
  fs.writeText = () => Promise.reject(Object.assign(new Error("open"), { code: "EACCES" }))
  await expect(checkPushState(fs, "/data", createPushStore(fs, "/data"))).rejects.toThrow(
    /^DATA_DIR cannot be read and written \(PermissionDenied\)$/,
  )
})

test("the start check refuses a damaged subscription file, naming the store's code", async () => {
  const fs = memoryFileSystem()
  fs.files.set(`/data/${PUSH_FILE}`, "{ not json")
  const check = checkPushState(fs, "/data", createPushStore(fs, "/data"))
  await expect(check).rejects.toThrow(
    /^push\.json cannot be used \(corrupt\); it was left as it is$/,
  )
  expect([...fs.files]).toEqual([[`/data/${PUSH_FILE}`, "{ not json"]])
})
