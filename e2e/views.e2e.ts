// Each test presses one control a screen test proves only up to its callback, so the wiring
// between the screen and the app state is tested here, in the browser, against Radicale.
import { expect, type Page, test } from "@playwright/test"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import {
  addSeededTask,
  deleteList,
  editOnServer,
  readList,
  type SeededList,
  seedTaskList,
} from "./fixtures/radicale.ts"
import { signIn } from "./sign-in.ts"

let list: SeededList | undefined

test.afterEach(async () => {
  if (list) await deleteList(list)
  list = undefined
})

/** Seeds a fresh list for this test, which `afterEach` removes. */
async function seed(title: string, extraLines: string[] = []): Promise<SeededList> {
  list = await seedTaskList(title, extraLines)
  return list
}

/** Opens a seeded list's own page and waits for its first task. */
async function openList(page: Page, list: SeededList): Promise<void> {
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: list.title, exact: true })).toBeVisible()
}

/** A date `days` from today in the browser's zone, as an iCalendar `DATE` value. */
function dateIn(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, `0`)).join(``)
}

test(`a search for a word in a task's title finds that task`, async ({ page }) => {
  // A word no other task on the shared Radicale has.
  const word = `zq${uuidV7().slice(-8)}`
  const list = await seed(`Renew the ${word} permit`)
  await addSeededTask(list, `Water the plants`)
  await signIn(page)

  await page.goto(`/search`)
  await page.getByRole(`searchbox`, { name: `Search tasks` }).fill(word)

  await expect(page.getByRole(`button`, { name: `Renew the ${word} permit`, exact: true }))
    .toBeVisible()
  await expect(page.getByRole(`button`, { name: `Water the plants`, exact: true })).toHaveCount(0)
})

test(`a task due in three days shows on Upcoming`, async ({ page }) => {
  await seed(`Send the parcel`, [`DUE;VALUE=DATE:${dateIn(3)}`])
  await signIn(page)

  await page.getByRole(`navigation`, { name: `Main navigation` }).getByRole(`link`, {
    name: `Upcoming`,
  }).click()

  await expect(page.getByRole(`button`, { name: `Send the parcel`, exact: true })).toBeVisible()
})

test(`Show completed brings back a task completed here and one completed elsewhere`, async ({ page }) => {
  const list = await seed(`Open errand`)
  const done = await addSeededTask(list, `Finished earlier`)
  await editOnServer(
    done,
    (text) => text.replace(`STATUS:NEEDS-ACTION`, `STATUS:COMPLETED\r\nCOMPLETED:20261001T090000Z`),
  )
  await openList(page, list)
  const open = page.getByRole(`button`, { name: `Open errand`, exact: true })
  const finished = page.getByRole(`button`, { name: `Finished earlier`, exact: true })
  await expect(finished).toHaveCount(0)

  await page.getByRole(`checkbox`, { name: /Open errand/ }).click()
  await expect(open).toHaveCount(0)
  await page.getByRole(`checkbox`, { name: `Show completed`, exact: true }).check()

  await expect(open).toBeVisible()
  await expect(finished).toBeVisible()
})

test(`Add subtask in the editor saves the subtask under its parent on the server`, async ({ page }) => {
  const list = await seed(`Plan the trip`)
  await openList(page, list)
  await page.getByRole(`button`, { name: `Plan the trip`, exact: true }).click()
  await expect(page).toHaveURL(/\/tasks\//)

  await page.getByLabel(`New subtask`).fill(`Book the train`)
  await page.getByRole(`button`, { name: `Add subtask`, exact: true }).click()

  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Book the train`)
  const ics = (await readList(list)).replaceAll(`\r\n `, ``)
  const subtask = ics.split(`BEGIN:VTODO`).find((part) => part.includes(`SUMMARY:Book the train`))!
  expect(subtask).toContain(`RELATED-TO`)
  expect(subtask).toContain(list.uid)
})
