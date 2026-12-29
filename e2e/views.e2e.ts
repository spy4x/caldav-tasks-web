// Each test presses one control a screen test proves only up to its callback, so the wiring
// between the screen and the app state is tested here, in the browser, against Radicale.
import { expect, type Locator, type Page, test } from "@playwright/test"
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
import { openTask, sidebarLink } from "./task-ui.ts"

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

  await sidebarLink(page, `Upcoming`).click()

  await expect(page.getByRole(`button`, { name: `Send the parcel`, exact: true })).toBeVisible()
})

test(`the Completed menu hides finished tasks, and All brings back ones completed here and elsewhere`, async ({ page }) => {
  const list = await seed(`Open errand`)
  const done = await addSeededTask(list, `Finished earlier`)
  await editOnServer(
    done,
    (text) => text.replace(`STATUS:NEEDS-ACTION`, `STATUS:COMPLETED\r\nCOMPLETED:20261001T090000Z`),
  )
  await openList(page, list)
  const open = page.getByRole(`button`, { name: `Open errand`, exact: true })
  const finished = page.getByRole(`button`, { name: `Finished earlier`, exact: true })
  // All is the default, so the task finished elsewhere shows at once.
  await expect(finished).toBeVisible()
  await page.getByTestId(`completed-range`).selectOption({ label: `Hidden` })
  await expect(finished).toHaveCount(0)

  await page.getByRole(`checkbox`, { name: /Open errand/ }).click()
  await expect(open).toHaveCount(0)
  await page.getByTestId(`completed-range`).selectOption({ label: `All` })

  await expect(open).toBeVisible()
  await expect(finished).toBeVisible()
})

test(`Add subtask in the editor saves the subtask under its parent on the server`, async ({ page }) => {
  const list = await seed(`Plan the trip`)
  await openList(page, list)
  await openTask(page, `Plan the trip`)
  await expect(page).toHaveURL(/\/tasks\//)

  await page.getByLabel(`New subtask`).fill(`Book the train`)
  await page.getByRole(`button`, { name: `Add subtask`, exact: true }).click()

  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Book the train`)
  const ics = (await readList(list)).replaceAll(`\r\n `, ``)
  const subtask = ics.split(`BEGIN:VTODO`).find((part) => part.includes(`SUMMARY:Book the train`))!
  expect(subtask).toContain(`RELATED-TO`)
  expect(subtask).toContain(list.uid)
})

test(`Enter in the editor's title field saves the task`, async ({ page }) => {
  const list = await seed(`Call the bank`)
  await openList(page, list)
  await openTask(page, `Call the bank`)

  await page.getByTestId(`task-title`).fill(`Call the bank today`)
  await page.getByTestId(`task-title`).press(`Enter`)

  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Call the bank today`)
})

test(`a row with many details keeps its title readable on a phone`, async ({ page }) => {
  const title = `Pay the electricity bill before they cut it off again`
  const list = await seed(title, [`DUE;VALUE=DATE:20200101`, `PRIORITY:1`])
  await page.setViewportSize({ width: 390, height: 844 })
  await openList(page, list)

  const box = await page.getByRole(`button`, { name: title, exact: true }).boundingBox()
  expect(box!.width).toBeGreaterThanOrEqual(150)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
    .toBe(0)
})

/** A list holding `depth` tasks, each a subtask of the one before: "Level 0" down. */
async function seedChain(depth: number): Promise<SeededList> {
  const list = await seed(`Level 0`)
  let parent = list.uid
  for (let level = 1; level < depth; level++) {
    const uid = uuidV7()
    await addSeededTask(list, `Level ${level}`, [`RELATED-TO:${parent}`], uid)
    parent = uid
  }
  return list
}

for (const [width, step] of [[320, 12], [390, 12], [768, 32], [1440, 32]]) {
  test(`at ${width}px each level of subtasks sits ${step}px further in`, async ({ page }) => {
    const list = await seedChain(5)
    await page.setViewportSize({ width, height: 900 })
    await openList(page, list)

    const lefts: number[] = []
    for (let level = 0; level < 5; level++) {
      const check = page.getByRole(`checkbox`, { name: `Complete Level ${level}` })
      lefts.push((await check.boundingBox())!.x)
    }
    expect(lefts.slice(1).map((x, i) => Math.round(x - lefts[i]))).toEqual([step, step, step, step])
    expect(await page.evaluate(() => document.documentElement.scrollWidth - globalThis.innerWidth))
      .toBe(0)
  })
}

test(`on a phone a deep row's level number and its menu items are easy to see and tap`, async ({ page }) => {
  const list = await seedChain(7)
  await page.setViewportSize({ width: 320, height: 900 })
  await openList(page, list)

  const middle = async (target: Locator) => {
    const box = (await target.boundingBox())!
    return box.y + box.height / 2
  }
  const marker = page.getByTestId(`task-indent`).filter({ hasText: `5` })
  const check = page.getByRole(`checkbox`, { name: `Complete Level 5` })
  expect(Math.abs(await middle(marker) - await middle(check))).toBeLessThanOrEqual(2)

  await page.getByRole(`button`, { name: `Actions for Level 0` }).click()
  for (const name of [`Edit`, `Delete`]) {
    const item = page.getByRole(`menuitem`, { name }).filter({ visible: true })
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
})

for (const width of [320, 390]) {
  test(`at ${width}px the handle and the menu sit on the title line, details under the title`, async ({ page }) => {
    const title = `Water the plants`
    const list = await seed(title, [`DUE;VALUE=DATE:20200101`])
    await page.setViewportSize({ width, height: 844 })
    await openList(page, list)

    const name = (await page.getByRole(`button`, { name: title, exact: true }).boundingBox())!
    for (const control of [`Reorder ${title}`, `Actions for ${title}`]) {
      const box = (await page.getByRole(`button`, { name: control }).boundingBox())!
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(Math.abs(box.y + box.height / 2 - (name.y + name.height / 2))).toBeLessThan(8)
    }
    await expect(page.getByRole(`button`, { name: `Edit ${title}` })).toBeHidden()
    await expect(page.getByRole(`button`, { name: `Delete ${title}` })).toBeHidden()
    const details = (await page.getByTestId(`task-details`).boundingBox())!
    expect(Math.round(details.x)).toBe(Math.round(name.x))
    expect(details.y).toBeGreaterThanOrEqual(name.y + name.height)
    for (const label of [`Completed tasks shown`, `Sort by`, `More actions`]) {
      expect((await page.getByLabel(label, { exact: true }).first().boundingBox())!.height)
        .toBeGreaterThanOrEqual(44)
    }
  })
}

test(`at 768px with a mouse the row's hidden buttons take no space`, async ({ page }) => {
  const title = `Water the plants`
  const list = await seed(title, [`DUE;VALUE=DATE:20200101`])
  await page.setViewportSize({ width: 768, height: 844 })
  await openList(page, list)

  const row = page.getByTestId(`task-row`)
  const meta = page.getByTestId(`task-details`)
  const gap = async () => {
    const r = (await row.boundingBox())!
    const m = (await meta.boundingBox())!
    return Math.round(r.x + r.width - (m.x + m.width))
  }
  expect(await gap()).toBe(16)
  expect((await meta.boundingBox())!.width).toBeLessThan(100)
  // Nor before the details: they stay on the title's line, right after the title's column.
  const column = (await page.getByTestId(`task-open`).locator(`..`).boundingBox())!
  const details = (await meta.boundingBox())!
  expect(Math.abs(details.y + details.height / 2 - column.y - column.height / 2))
    .toBeLessThanOrEqual(2)
  expect(details.x - column.x - column.width).toBeLessThanOrEqual(16)
  await row.hover()
  await expect(page.getByRole(`button`, { name: `Edit ${title}` })).toHaveCSS(`opacity`, `1`)
  expect(await gap()).toBe(16)
})

for (const width of [768, 1024, 1180]) {
  test(`at ${width}px pointing at a row moves nothing`, async ({ page }) => {
    const parent = `Pack the kitchen before the movers come`
    const list = await seed(parent, [`DUE;VALUE=DATE:20200101`, `PRIORITY:1`])
    await addSeededTask(list, `Oat milk and bread`, [`RELATED-TO:${list.uid}`], uuidV7())
    await page.setViewportSize({ width, height: 844 })
    await openList(page, list)

    const rows = page.getByTestId(`task-row`)
    await expect(rows).toHaveCount(2)
    const places = async () => {
      const boxes = []
      for (const part of [rows, page.getByTestId(`task-open`), page.getByTestId(`task-details`)]) {
        for (const one of await part.all()) boxes.push(await one.boundingBox())
      }
      return boxes
    }
    await page.mouse.move(0, 0)
    const still = await places()
    for (const [index, title] of [parent, `Oat milk and bread`].entries()) {
      await rows.nth(index).hover()
      await expect(page.getByRole(`button`, { name: `Edit ${title}` })).toHaveCSS(`opacity`, `1`)
      expect(await places()).toEqual(still)
    }
  })
}

test(`at 768px a deeply nested row's buttons stay on the title's line`, async ({ page }) => {
  const list = await seed(`Level 1`)
  let parent = list.uid
  for (let level = 2; level <= 7; level++) {
    const uid = uuidV7()
    await addSeededTask(list, `Level ${level}`, [`RELATED-TO:${parent}`], uid)
    parent = uid
  }
  await page.setViewportSize({ width: 768, height: 844 })
  await openList(page, list)

  const rows = page.getByTestId(`task-row`)
  await expect(rows).toHaveCount(7)
  for (let level = 1; level <= 7; level++) {
    const row = rows.nth(level - 1)
    await row.hover()
    const edit = page.getByRole(`button`, { name: `Edit Level ${level}` })
    await expect(edit).toHaveCSS(`opacity`, `1`)
    const title = (await row.getByTestId(`task-open`).boundingBox())!
    const button = (await edit.boundingBox())!
    const middle = button.y + button.height / 2
    expect(middle, `level ${level}`).toBeGreaterThan(title.y)
    expect(middle, `level ${level}`).toBeLessThan(title.y + title.height)
  }
})

test(`on a phone the edit page's controls and the subtask toggle are at least 44px high`, async ({ page }) => {
  const list = await seed(`Weekly shop`, [
    `DTSTART;VALUE=DATE:20200101`,
    `DUE;VALUE=DATE:20200101`,
    `RRULE:FREQ=WEEKLY;BYDAY=WE`,
    `BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Shop\r\nTRIGGER;RELATED=END:PT0S\r\nEND:VALARM`,
  ])
  await addSeededTask(list, `Oat milk`, [`RELATED-TO:${list.uid}`], uuidV7())
  await page.setViewportSize({ width: 390, height: 844 })
  await openList(page, list)
  expect((await page.getByTestId(`task-expand`).boundingBox())!.height).toBeGreaterThanOrEqual(44)

  await page.getByRole(`button`, { name: `Actions for Weekly shop` }).click()
  await page.getByRole(`menuitem`, { name: `Edit` }).filter({ visible: true }).click()
  const editor = page.locator(`.task-editor`)
  await expect(editor.getByRole(`button`, { name: `Save changes` })).toBeVisible()
  const small = await editor.evaluate((root) => {
    for (const details of root.querySelectorAll(`details`)) details.open = true
    return [
      ...root.querySelectorAll(
        `button, summary, select, input:not([type=checkbox], [type=radio]), label:has([type=radio])`,
      ),
    ]
      .map((control) => {
        // The due date's input lies inside the box that is drawn for it, and the box is what shows.
        const box = control.id === `task-due-date` ? control.parentElement! : control
        return { html: control.outerHTML.slice(0, 160), height: box.getBoundingClientRect().height }
      })
      .filter(({ height }) => height > 0 && height < 44)
  })
  expect(small).toEqual([])
  await expect(editor.getByTestId(`task-reminder-remove`)).toBeVisible()
  await expect(editor.getByRole(`radio`, { name: `From the due date` })).toBeVisible()
})
