import { expect, type Page, test } from "@playwright/test"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import {
  addSeededTask,
  deleteList,
  deleteOnServer,
  editOnServer,
  readList,
  readTask,
  retitleOnServer,
  type SeededList,
  seedTaskList,
} from "./fixtures/radicale.ts"
import { signIn, underWorker } from "./sign-in.ts"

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

const waiting = (page: Page, count: number) =>
  page.getByText(`Offline, ${count} ${count === 1 ? `change` : `changes`} waiting`)

test("a task added, edited, completed and deleted offline reaches the server after reconnect", async ({ page, context }) => {
  const toComplete = await addSeededTask(list, `To complete`)
  await addSeededTask(list, `To delete`)
  await openList(page)
  await expect(page.getByRole(`button`, { name: `To delete`, exact: true })).toBeVisible()

  await context.setOffline(true)

  await page.getByTestId(`quick-add-input`).fill(`Offline new`)
  await page.getByTestId(`quick-add-submit`).click()
  await expect(page.getByRole(`button`, { name: `Offline new`, exact: true })).toBeVisible()

  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-title`).fill(`Seeded renamed`)
  await page.getByTestId(`task-save`).click()
  await expect(page.getByRole(`button`, { name: `Seeded renamed`, exact: true })).toBeVisible()

  await page.getByRole(`checkbox`, { name: /To complete/ }).click()
  await expect(page.getByRole(`button`, { name: `To complete`, exact: true })).toHaveCount(0)

  await page.getByRole(`button`, { name: `To delete`, exact: true }).click()
  await page.getByRole(`button`, { name: `More actions` }).click()
  await page.getByRole(`menuitem`, { name: `Delete` }).click()
  await page.getByRole(`button`, { name: `Delete` }).last().click()
  await expect(page.getByRole(`button`, { name: `To delete`, exact: true })).toHaveCount(0)

  await expect(waiting(page, 4)).toBeVisible()
  // Nothing has left the device.
  const before = await readList(list)
  expect(before).toContain(`SUMMARY:Seeded errand`)
  expect(before).toContain(`SUMMARY:To delete`)
  expect(before).not.toContain(`Offline new`)
  expect(await readTask(toComplete)).not.toContain(`STATUS:COMPLETED`)

  await context.setOffline(false)

  await expect.poll(async () => {
    const text = await readList(list)
    return text.includes(`SUMMARY:Offline new`) && text.includes(`SUMMARY:Seeded renamed`) &&
      !text.includes(`SUMMARY:To delete`) &&
      (await readTask(toComplete)).includes(`STATUS:COMPLETED`)
  }).toBe(true)
  await expect(page.getByText(/waiting/)).toHaveCount(0)
  await expect(page.getByText(`Offline: showing your last copy`)).toHaveCount(0)
})

test("a task changed on the server while offline offers Keep mine, which writes the offline edit over it", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-title`).fill(`Mine`)
  await page.getByTestId(`task-save`).click()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toBeVisible()
  await retitleOnServer(list.taskUrl, `Theirs`)

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  expect(await readTask(list.taskUrl)).toContain(`SUMMARY:Theirs`)
  await page.getByRole(`button`, { name: `Keep mine` }).click()

  await expect.poll(async () => await readTask(list.taskUrl)).toContain(`SUMMARY:Mine`)
  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toHaveCount(0)
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toBeVisible()
})

test("Keep mine after an offline notes edit leaves the title another device wrote and writes the notes", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-notes`).fill(`My notes`)
  await page.getByTestId(`task-save`).click()
  await expect(waiting(page, 1)).toBeVisible()
  await retitleOnServer(list.taskUrl, `Theirs`)

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  await page.getByRole(`button`, { name: `Keep mine` }).click()

  await expect.poll(async () => await readTask(list.taskUrl)).toContain(`DESCRIPTION:My notes`)
  expect(await readTask(list.taskUrl)).toContain(`SUMMARY:Theirs`)
  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toHaveCount(0)
  await expect(page.getByRole(`button`, { name: `Theirs`, exact: true })).toBeVisible()
})

test("Keep mine when both changed the title writes the offline title and keeps the due date another device set", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-title`).fill(`Mine`)
  await page.getByTestId(`task-save`).click()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toBeVisible()
  await editOnServer(
    list.taskUrl,
    (text) => text.replace(/^SUMMARY:.*$/m, `SUMMARY:Theirs\r\nDUE;VALUE=DATE:20270115`),
  )

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  await page.getByRole(`button`, { name: `Keep mine` }).click()

  await expect.poll(async () => await readTask(list.taskUrl)).toContain(`SUMMARY:Mine`)
  expect(await readTask(list.taskUrl)).toContain(`DUE;VALUE=DATE:20270115`)
  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toHaveCount(0)
})

test("Keep mine that cannot complete the task as changed elsewhere says why, writes nothing and leaves Use theirs", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`checkbox`, { name: /Seeded errand/ }).click()
  await expect(waiting(page, 1)).toBeVisible()
  // Another device makes the task repeat from a start date, with no due date to move on.
  await editOnServer(
    list.taskUrl,
    (text) =>
      text.replace(
        /^SUMMARY:.*$/m,
        `SUMMARY:Theirs\r\nRRULE:FREQ=WEEKLY\r\nDTSTART;VALUE=DATE:20270104`,
      ),
  )

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  await page.getByRole(`button`, { name: `Keep mine` }).click()

  const why =
    `Keep mine is not possible: the task as it was changed elsewhere cannot be completed here. Use theirs, then complete it in Tasks.org.`
  // On the card, which keeps it, and in the toast, which announces it.
  await expect(page.locator(`[data-conflict-id]`).getByText(why)).toBeVisible()
  await expect(page.getByRole(`alert`).filter({ hasText: why })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Keep mine` })).toHaveCount(0)
  expect(await readTask(list.taskUrl)).not.toContain(`STATUS:COMPLETED`)

  await page.getByRole(`button`, { name: `Use theirs` }).click()

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toHaveCount(0)
  await expect(page.getByRole(`button`, { name: `Theirs`, exact: true })).toBeVisible()
})

test("a task changed on the server while offline offers Use theirs, which drops the offline edit", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-title`).fill(`Mine`)
  await page.getByTestId(`task-save`).click()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toBeVisible()
  await retitleOnServer(list.taskUrl, `Theirs`)

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  await page.getByRole(`button`, { name: `Use theirs` }).click()

  await expect(page.getByRole(`button`, { name: `Theirs`, exact: true })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toHaveCount(0)
  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toHaveCount(0)
  expect(await readTask(list.taskUrl)).toContain(`SUMMARY:Theirs`)
})

test("a task deleted on the server while offline can only be discarded", async ({ page, context }) => {
  await openList(page)
  await context.setOffline(true)
  await page.getByRole(`button`, { name: `Seeded errand`, exact: true }).click()
  await page.getByTestId(`task-title`).fill(`Mine`)
  await page.getByTestId(`task-save`).click()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toBeVisible()
  await deleteOnServer(list.taskUrl)

  await context.setOffline(false)

  await expect(page.getByRole(`heading`, { name: `1 change needs your choice` })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Keep mine` })).toHaveCount(0)
  await page.getByRole(`button`, { name: `Discard mine` }).click()
  await expect(page.getByRole(`button`, { name: `Mine`, exact: true })).toHaveCount(0)
})

test("a reload while offline keeps the queued writes, and they are sent when the network returns", async ({ page, context }) => {
  await openList(page)
  await underWorker(page)
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.getByTestId(`quick-add-input`).fill(`Kept offline`)
  await page.getByTestId(`quick-add-submit`).click()
  await expect(page.getByRole(`button`, { name: `Kept offline`, exact: true })).toBeVisible()

  await page.reload()

  await expect(page.getByRole(`button`, { name: `Kept offline`, exact: true })).toBeVisible()
  await expect(waiting(page, 1)).toBeVisible()
  expect(await readList(list)).not.toContain(`Kept offline`)

  await context.setOffline(false)

  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Kept offline`)
  await expect(page.getByText(/waiting/)).toHaveCount(0)
})

test("a task with subtasks deleted offline takes them all, a reload keeps every delete, and none is left on the server after reconnect", async ({ page, context }) => {
  const parent = uuidV7()
  const child = uuidV7()
  await addSeededTask(list, `Parent`, [], parent)
  await addSeededTask(list, `Child`, [`RELATED-TO:${parent}`], child)
  await addSeededTask(list, `Grandchild`, [`RELATED-TO:${child}`])
  await openList(page)
  await underWorker(page)
  await expect(page.getByRole(`button`, { name: `Grandchild`, exact: true })).toBeVisible()
  await context.setOffline(true)

  await page.getByRole(`button`, { name: `Parent`, exact: true }).click()
  await page.getByRole(`button`, { name: `More actions` }).click()
  await page.getByRole(`menuitem`, { name: `Delete` }).click()
  const question = page.getByTestId(`task-delete-dialog`)
  await expect(question.getByRole(`heading`, { name: `Delete this task and its 2 subtasks?` }))
    .toBeVisible()
  await question.getByRole(`button`, { name: `Delete` }).click()

  // The editor has left for the list; reloading the editor's address would open "Not found".
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
  for (const title of [`Parent`, `Child`, `Grandchild`]) {
    await expect(page.getByRole(`button`, { name: title, exact: true })).toHaveCount(0)
  }
  await expect(waiting(page, 3)).toBeVisible()

  await page.reload()

  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Parent`, exact: true })).toHaveCount(0)
  await expect(waiting(page, 3)).toBeVisible()
  const before = await readList(list)
  for (const title of [`Parent`, `Child`, `Grandchild`]) {
    expect(before).toContain(`SUMMARY:${title}\r\n`)
  }

  await context.setOffline(false)

  await expect.poll(async () => {
    const stored = await readList(list)
    return [`Parent`, `Child`, `Grandchild`].filter((title) =>
      stored.includes(`SUMMARY:${title}\r\n`)
    )
  }).toEqual([])
  expect(await readList(list)).toContain(`SUMMARY:Seeded errand`)
  await expect(page.getByText(/waiting/)).toHaveCount(0)
})

for (
  const [name, arrives] of [
    [`its answer was lost`, true],
    [`the request never reached the server`, false],
  ] as const
) {
  test(`a task added when ${name} and then deleted is gone from the server and the queue after reconnect, with no choice to make`, async ({ page, context }) => {
    await openList(page)
    await context.setOffline(true)
    await page.getByTestId(`quick-add-input`).fill(`Short lived`)
    await page.getByTestId(`quick-add-submit`).click()
    await expect(page.getByRole(`button`, { name: `Short lived`, exact: true })).toBeVisible()
    await expect(waiting(page, 1)).toBeVisible()

    // The network comes back badly: the create is sent, and either the server stores the task and
    // the answer is lost, or the request is lost. Nothing else gets through.
    let creates = 0
    await page.route(`**/api/caldav/**`, async (route) => {
      if (route.request().method() === `POST` && creates++ === 0 && arrives) {
        // Playwright's own fetch leaves out the header the server's same-origin check reads.
        await route.fetch({
          headers: { ...await route.request().allHeaders(), "sec-fetch-site": `same-origin` },
        })
      }
      await route.abort()
    })
    await context.setOffline(false)
    await expect.poll(() => creates).toBeGreaterThan(0)
    if (arrives) await expect.poll(async () => await readList(list)).toContain(`Short lived`)

    await page.getByRole(`button`, { name: `Short lived`, exact: true }).click()
    await page.getByRole(`button`, { name: `More actions` }).click()
    await page.getByRole(`menuitem`, { name: `Delete` }).click()
    await page.getByRole(`button`, { name: `Delete` }).last().click()
    await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
    await expect(page.getByRole(`button`, { name: `Short lived`, exact: true })).toHaveCount(0)
    await expect(waiting(page, 1)).toBeVisible()
    expect((await readList(list)).includes(`Short lived`)).toBe(arrives)

    // The network is back for good.
    const deletes: string[] = []
    page.on(`request`, (request) => {
      if (request.method() === `DELETE`) deletes.push(new URL(request.url()).pathname)
    })
    await page.unroute(`**/api/caldav/**`)
    await context.setOffline(true)
    await context.setOffline(false)

    await expect(page.getByText(/waiting/)).toHaveCount(0)
    await expect(page.getByText(`Offline: showing your last copy`)).toHaveCount(0)
    await expect(page.getByRole(`heading`, { name: /needs? your choice/ })).toHaveCount(0)
    await expect(page.getByRole(`button`, { name: `Short lived`, exact: true })).toHaveCount(0)
    await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
    const stored = await readList(list)
    expect(stored).not.toContain(`Short lived`)
    expect(stored).toContain(`SUMMARY:Seeded errand`)
    // A task the server never stored is not deleted there; one it stored is deleted once.
    expect(deletes).toEqual(arrives ? [`/api/caldav/object`] : [])
  })
}
