import { expect, type Page, test } from "@playwright/test"
import {
  addSeededTask,
  deleteList,
  readTask,
  type SeededList,
  seedTaskList,
} from "./fixtures/radicale.ts"
import { signIn } from "./sign-in.ts"

let list: SeededList
let urls: Record<string, string>

const sortOrderOf = async (name: string) =>
  Number((await readTask(urls[name])).match(/X-APPLE-SORT-ORDER:(-?\d+)/)?.[1])

test.beforeEach(async () => {
  // The seeded task has no position, so it sits after the three below.
  list = await seedTaskList(`Seeded errand`, [])
  urls = {
    First: await addSeededTask(list, `First`, [`X-APPLE-SORT-ORDER:100`]),
    Second: await addSeededTask(list, `Second`, [`X-APPLE-SORT-ORDER:200`]),
    Third: await addSeededTask(list, `Third`, [`X-APPLE-SORT-ORDER:300`]),
  }
})

test.afterEach(async () => await deleteList(list))

async function openList(page: Page) {
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: `First`, exact: true })).toBeVisible()
}

/** Where a row's handle is drawn once the pointer is over the row, which is when it shows. */
async function handleBox(page: Page, title: string) {
  await page.getByTestId(`task-row`).filter({ hasText: title }).hover()
  return (await page.getByRole(`button`, { name: `Reorder ${title}` }).boundingBox())!
}

const shown = (page: Page) => page.getByTestId(`task-open`).allTextContents()

test("moving a task with the keyboard writes only that task and survives a reload", async ({ page }) => {
  await openList(page)
  expect((await shown(page)).slice(0, 3)).toEqual([`First`, `Second`, `Third`])
  const before = { First: await readTask(urls.First), Second: await readTask(urls.Second) }

  const handle = page.getByRole(`button`, { name: `Reorder Third` })
  await handle.focus()
  await page.keyboard.press(`Space`)
  await page.keyboard.press(`ArrowUp`)
  await page.keyboard.press(`ArrowUp`)
  await page.keyboard.press(`Space`)

  await expect.poll(async () => (await shown(page)).slice(0, 3)).toEqual([
    `Third`,
    `First`,
    `Second`,
  ])
  await expect.poll(() => sortOrderOf(`Third`)).toBeLessThan(100)
  expect(await readTask(urls.First)).toBe(before.First)
  expect(await readTask(urls.Second)).toBe(before.Second)

  await page.reload()
  await expect(page.getByRole(`button`, { name: `First`, exact: true })).toBeVisible()
  expect((await shown(page)).slice(0, 3)).toEqual([`Third`, `First`, `Second`])
})

test("dragging a handle with the mouse moves the task below the next one", async ({ page }) => {
  await openList(page)
  const to = await handleBox(page, `Second`)
  const from = await handleBox(page, `First`)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  // The lower edge of the row: its middle would make First a subtask of Second.
  await page.mouse.move(to.x + to.width / 2, to.y + to.height, { steps: 10 })
  await page.mouse.up()

  await expect.poll(async () => (await shown(page)).slice(0, 3)).toEqual([
    `Second`,
    `First`,
    `Third`,
  ])
  await expect.poll(() => sortOrderOf(`First`)).toBeGreaterThan(200)
})

test("dropping a task on the middle of another makes it a subtask on the server", async ({ page }) => {
  await openList(page)
  const to = await handleBox(page, `First`)
  const from = await handleBox(page, `Third`)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()

  const parent = (await readTask(urls.First)).match(/^UID:(.*)$/m)![1].trim()
  await expect.poll(async () => await readTask(urls.Third)).toContain(`:${parent}`)
  await page.getByRole(`button`, { name: `Undo` }).click()
  await expect.poll(async () => await readTask(urls.Third)).not.toContain(`RELATED-TO`)
})

test("a list in another sort order has no drag handles", async ({ page }) => {
  await openList(page)
  await expect(page.getByRole(`button`, { name: `Reorder First` })).toBeVisible()
  await page.getByTestId(`sort`).selectOption({ label: `Title` })
  await expect(page.getByRole(`button`, { name: /^Reorder / })).toHaveCount(0)
})

test("a quick tap on a handle leaves no drag behind for the next click to drop", async ({ page }) => {
  await openList(page)
  const before = await readTask(urls.First)
  const third = (await page.getByTestId(`task-row`).filter({ hasText: `Third` }).boundingBox())!
  // Released as soon as the row has redrawn, before the next frame: the shortest tap there is.
  await page.getByRole(`button`, { name: `Reorder First` }).evaluate(async (handle) => {
    const send = (type: string) =>
      handle.dispatchEvent(new PointerEvent(type, { button: 0, bubbles: true }))
    send(`pointerdown`)
    await Promise.resolve()
    await Promise.resolve()
    send(`pointerup`)
  })
  await expect(page.getByRole(`button`, { name: `Reorder First` }))
    .toHaveAttribute(`aria-pressed`, `false`)

  await page.mouse.move(third.x + third.width - 200, third.y + third.height - 4, { steps: 3 })
  await page.mouse.down()
  await page.mouse.up()
  // A write would be on its way by now, and the reload shows what the server holds.
  await page.reload()
  await expect(page.getByRole(`button`, { name: `First`, exact: true })).toBeVisible()
  expect((await shown(page)).slice(0, 3)).toEqual([`First`, `Second`, `Third`])
  expect(await readTask(urls.First)).toBe(before)
})
