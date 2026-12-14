import { expect, type Page, test } from "@playwright/test"
import { addSeededTask, deleteList, type SeededList, seedTaskList } from "./fixtures/radicale.ts"
import { signIn } from "./sign-in.ts"

let list: SeededList

test.beforeEach(async () => {
  list = await seedTaskList(`Seeded errand`)
})

test.afterEach(async () => await deleteList(list))

/** Opens the seeded list's own page, where a quick add lands in the list the test removes. */
async function openList(page: Page): Promise<void> {
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
}

/** Every record of every IndexedDB database of the page, as one JSON text. */
function stored(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const records: unknown[] = []
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      for (const store of db.objectStoreNames) {
        records.push(
          ...await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(store).objectStore(store).getAll()
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          }),
        )
      }
      db.close()
    }
    return JSON.stringify(records)
  })
}

test(`signing out in Settings leaves no task in the browser's storage`, async ({ page }) => {
  await openList(page)
  expect(await stored(page)).toContain(`Seeded errand`)

  await page.goto(`/settings`)
  await page.getByRole(`button`, { name: `Sign out`, exact: true }).click()

  await expect(page.getByRole(`heading`, { name: `Sign in` })).toBeVisible()
  // The Sign out button went with Settings: the keyboard carries on in the password field.
  await expect(page.getByLabel(`Password`)).toBeFocused()
  // The tab no longer names the page the person signed out from.
  await expect(page).toHaveTitle(`Tasks`)
  await expect.poll(() => stored(page)).not.toContain(`Seeded errand`)
  expect(await page.evaluate(() => localStorage.getItem(`session:signed-in`))).toBeNull()
})

test(`a page load after the session ended on the server leaves no task in the browser's storage`, async ({ page, context }) => {
  await openList(page)
  expect(await stored(page)).toContain(`Seeded errand`)

  // What the server sees once the session ran out or `SESSION_SECRET` changed: no valid cookie.
  await context.clearCookies()
  await page.reload()

  await expect(page.getByRole(`heading`, { name: `Sign in` })).toBeVisible()
  await expect.poll(() => stored(page)).not.toContain(`Seeded errand`)
})

test(`signing out with a change that was not sent asks first, and a yes removes it from the browser`, async ({ page }) => {
  await openList(page)
  // The write gets no answer, so it waits in the queue while every other request works.
  await page.route(
    `**/api/caldav/objects`,
    (route) => route.request().method() === `POST` ? route.abort() : route.continue(),
  )
  await page.getByTestId(`quick-add-input`).fill(`Not sent yet`)
  await page.getByTestId(`quick-add-submit`).click()
  await expect(page.getByRole(`button`, { name: `Not sent yet`, exact: true })).toBeVisible()
  await expect.poll(() => stored(page)).toContain(`Not sent yet`)

  await page.goto(`/settings`)
  const signOut = page.getByRole(`button`, { name: `Sign out`, exact: true })
  await signOut.click()
  const question = page.getByRole(`alertdialog`, { name: `Sign out with unsent changes?` })
  await expect(question).toContainText(`1 change made on this device has not been sent`)

  await question.getByRole(`button`, { name: `Stay signed in` }).last().click()
  await expect(question).toHaveCount(0)
  await expect(page.getByRole(`heading`, { name: `Settings` })).toBeVisible()
  expect(await stored(page)).toContain(`Not sent yet`)

  await signOut.click()
  await question.getByRole(`button`, { name: `Sign out and lose unsent changes` }).click()

  await expect(page.getByRole(`heading`, { name: `Sign in` })).toBeVisible()
  await expect.poll(() => stored(page)).not.toContain(`Not sent yet`)
})

test(`signing out in one tab signs out the other, which leaves no task behind once its refresh ends`, async ({ page, context }) => {
  await openList(page)
  // A change on the server, so the other tab's first refresh fetches the list's tasks.
  await addSeededTask(list, `Second errand`)

  const other = await context.newPage()
  let fetched = () => {}
  const held = new Promise<void>((resolve) => fetched = resolve)
  let release = () => {}
  const released = new Promise<void>((resolve) => release = resolve)
  let written = () => {}
  const answered = new Promise<void>((resolve) => written = resolve)
  // The other tab's tasks are read while the session is good and arrive after the sign-out.
  await other.route(`**/api/caldav/objects?*`, async (route) => {
    const response = await route.fetch()
    fetched()
    await released
    await route.fulfill({ response })
    written()
  }, { times: 1 })
  await other.goto(page.url())
  await held

  await page.goto(`/settings`)
  await page.getByRole(`button`, { name: `Sign out`, exact: true }).click()
  await expect(page.getByRole(`heading`, { name: `Sign in` })).toBeVisible()

  await expect(other.getByRole(`heading`, { name: `Sign in` })).toBeVisible()
  release()
  await answered
  await expect.poll(() => stored(other)).not.toMatch(/Seeded errand|Second errand/)
  await other.close()
})
