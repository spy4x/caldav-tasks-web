import { expect, test } from "@playwright/test"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import {
  addSeededTask,
  deleteList,
  editOnServer,
  readList,
  readTask,
  type SeededList,
  seedTaskList,
} from "./fixtures/radicale.ts"
import { pageTitle, signIn, submitPassword } from "./sign-in.ts"
import { addTask, moreOptions, openTask } from "./task-ui.ts"

let list: SeededList

test.beforeEach(async () => {
  list = await seedTaskList(`Seeded errand`, [
    `DUE;VALUE=DATE:20200101`,
    `X-E2E-KEEP:still here`,
    `BEGIN:VALARM`,
    `ACTION:DISPLAY`,
    `DESCRIPTION:Reminder`,
    `TRIGGER:-PT15M`,
    `END:VALARM`,
  ])
})

test.afterEach(async () => await deleteList(list))

test("adds a task to a list, edits its title, completes it and undoes the completion", async ({ page }) => {
  await signIn(page)
  await expect(pageTitle(page)).toHaveText(`Today`)

  // Quick add on a list's own page lands in that list, which the test removes afterwards. On
  // Today it would go to the account's first list and leave the task behind on Radicale.
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
  await addTask(page, `Pay the rent`)
  const row = page.getByRole(`button`, { name: `Pay the rent`, exact: true })
  await expect(row).toBeVisible()

  await openTask(page, `Pay the rent`)
  await expect(page).toHaveURL(/\/tasks\//)
  await page.getByTestId(`task-title`).fill(`Pay the rent today`)
  await page.getByTestId(`task-save`).click()
  await expect(page).toHaveURL(/\/lists\//)
  const renamed = page.getByRole(`button`, { name: `Pay the rent today`, exact: true })
  await expect(renamed).toBeVisible()

  // A completed task moves to the Completed section; Undo brings it back to the open ones.
  const done = page.getByTestId(`completed-section`)
  await page.getByRole(`checkbox`, { name: /Pay the rent today/ }).click()
  await expect(done.getByRole(`button`, { name: `Pay the rent today`, exact: true }))
    .toBeVisible()
  await page.getByRole(`button`, { name: `Undo` }).click()
  await expect(done.getByRole(`button`, { name: `Pay the rent today`, exact: true }))
    .toHaveCount(0)
  await expect(renamed).toBeVisible()
})

test("a quick-add line with a tag, a time and a priority shows chips and saves all three", async ({ page }) => {
  // The quick add, with its chips, is the phone's New task field; a desktop uses the sidebar's.
  await page.setViewportSize({ width: 375, height: 812 })
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()

  await page.getByTestId(`quick-add-input`).fill(`Call Anna #work 2099-01-05 3pm !high`)
  const chips = page.getByTestId(`quick-add-chips`)
  await expect(chips).toContainText(`Tag work`)
  await expect(chips).toContainText(/Due .*15:00/)
  await expect(chips).toContainText(`High priority`)
  await expect(page.getByTestId(`quick-add-live`)).toHaveText(
    /^Tag work, Due .*15:00, High priority$/,
  )

  await page.getByTestId(`quick-add-input`).press(`Enter`)
  await expect(page.getByRole(`button`, { name: /^Call Anna/ })).toBeVisible()
  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Call Anna`)
  const ics = (await readList(list)).replaceAll(`\r\n `, ``)
  const todo = ics.split(`BEGIN:VTODO`).find((part) => part.includes(`SUMMARY:Call Anna`))!
  expect(todo).toContain(`CATEGORIES:work`)
  expect(todo).toContain(`PRIORITY:1`)
  expect(todo).toContain(`DUE:20990105T150000\r\n`)
})

test("an edit keeps the reminder and the property this app does not know on the server", async ({ page }) => {
  await signIn(page)
  await openTask(page, `Seeded errand`)
  await page.getByTestId(`task-title`).fill(`Seeded errand edited`)
  await page.getByTestId(`task-save`).click()
  await expect(page).toHaveURL(/\/$/)

  await expect.poll(async () => await readTask(list.taskUrl)).toContain(
    `SUMMARY:Seeded errand edited`,
  )
  const ics = await readTask(list.taskUrl)
  expect(ics).toContain(`BEGIN:VALARM`)
  expect(ics).toContain(`TRIGGER:-PT15M`)
  expect(ics).toContain(`X-E2E-KEEP:still here`)
})

test("a weekly repeat and a reminder survive a reload, and removing them removes them on the server", async ({ page }) => {
  await signIn(page)
  await openTask(page, `Seeded errand`)
  await expect(page.getByTestId(`task-reminder`)).toHaveCount(1)

  await moreOptions(page)
  await page.getByLabel(`Repeat`).selectOption({ label: `Weekly` })
  await page.getByLabel(`New reminder`).selectOption({ label: `Before due` })
  await page.getByLabel(`Amount`).fill(`1`)
  await page.getByLabel(`Unit`).selectOption({ label: `hours` })
  await page.getByRole(`button`, { name: `Add reminder` }).click()
  await expect(page.getByTestId(`task-reminder`)).toHaveCount(2)
  await page.getByTestId(`task-save`).click()
  await expect(page).toHaveURL(/\/$/)
  await expect.poll(async () => await readTask(list.taskUrl)).toContain(
    `RRULE:FREQ=WEEKLY;INTERVAL=1`,
  )
  expect(await readTask(list.taskUrl)).toContain(`-PT1H`)

  await page.reload()
  await openTask(page, `Seeded errand`)
  await expect(page.getByLabel(`Repeat`)).toHaveValue(`2`)
  await expect(page.getByTestId(`task-reminder`)).toHaveCount(2)
  await expect(page.getByText(`1 hour before due`)).toBeVisible()

  await page.getByLabel(`Repeat`).selectOption({ label: `Does not repeat` })
  await page.getByRole(`button`, { name: /^Remove reminder/ }).first().click()
  await page.getByRole(`button`, { name: /^Remove reminder/ }).first().click()
  await expect(page.getByTestId(`task-reminder`)).toHaveCount(0)
  await page.getByTestId(`task-save`).click()
  await expect(page).toHaveURL(/\/$/)
  await expect.poll(async () => await readTask(list.taskUrl)).not.toContain(`RRULE`)
  const cleared = await readTask(list.taskUrl)
  expect(cleared).not.toContain(`VALARM`)
  expect(cleared).toContain(`X-E2E-KEEP:still here`)

  await page.reload()
  await openTask(page, `Seeded errand`)
  await expect(page.getByLabel(`Repeat`)).toHaveValue(`none`)
  await expect(page.getByTestId(`task-reminder`)).toHaveCount(0)
})

test("a task whose UID holds @ / ? # or + opens from the list and after a reload", async ({ page }) => {
  const uids = [`at@example.com`, `sl/ash`, `que?stion`, `ha#sh`, `plus+sign`]
  for (const uid of uids) await addSeededTask(list, `Task ${uid}`, [], uid)
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  for (const uid of uids) {
    await page.goto(`/lists/${encodeURIComponent(slug)}`)
    await openTask(page, `Task ${uid}`)
    await expect(page).toHaveURL(`/tasks/${encodeURIComponent(uid)}`)
    await expect(page.getByTestId(`task-title`)).toHaveValue(`Task ${uid}`)

    await page.reload()
    await expect(page.getByTestId(`task-title`)).toHaveValue(`Task ${uid}`)
  }
})

test("the sort and the tag filter of a list survive a reload", async ({ page }) => {
  await addSeededTask(list, `Zebra`, [`CATEGORIES:home`, `PRIORITY:1`])
  await addSeededTask(list, `Apple`, [`CATEGORIES:work`, `PRIORITY:9`])
  await signIn(page)
  await page.goto(new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!.replace(
    /^/,
    `/lists/`,
  ))
  const titles = page.getByTestId(`task-tree`).getByRole(`button`)
  await expect(titles.first()).toBeVisible()

  await page.getByTestId(`sort`).selectOption({ label: `Title` })
  await expect(page).toHaveURL(/sort=title/)
  await page.getByTestId(`tag-filter`).selectOption({ label: `#home` })
  await expect(page).toHaveURL(/tags=home/)
  await expect(page.getByRole(`button`, { name: `Apple`, exact: true })).toHaveCount(0)

  await page.reload()
  await expect(page).toHaveURL(/sort=title/)
  await expect(page).toHaveURL(/tags=home/)
  await expect(page.getByTestId(`sort`)).toHaveValue(`4`)
  await expect(page.getByRole(`button`, { name: `Zebra`, exact: true })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Apple`, exact: true })).toHaveCount(0)
})

test("undoing a delete puts the task back on the server", async ({ page }) => {
  await signIn(page)
  await openTask(page, `Seeded errand`)
  await page.getByTestId(`task-delete`).click()
  await page.getByTestId(`task-delete-dialog`).getByRole(`button`, { name: `Delete` }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect.poll(async () => await readList(list)).not.toContain(`SUMMARY:Seeded errand`)

  await page.getByRole(`button`, { name: `Undo` }).click()
  await expect(page.getByRole(`button`, { name: `Seeded errand`, exact: true })).toBeVisible()
  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Seeded errand`)
  const restored = await readList(list)
  expect(restored).toContain(`X-E2E-KEEP:still here`)
  expect(restored).toContain(`TRIGGER:-PT15M`)
})

test("deleting a task with subtasks asks how many, removes them all from the server, and Undo puts them back", async ({ page }) => {
  const parent = uuidV7()
  const child = uuidV7()
  await addSeededTask(list, `Parent`, [], parent)
  await addSeededTask(list, `Child`, [`RELATED-TO:${parent}`], child)
  await addSeededTask(list, `Grandchild`, [`RELATED-TO:${child}`])
  // A completed subtask: the list shows it under its open parent, crossed out.
  const done = await addSeededTask(list, `Done child`, [`RELATED-TO:${parent}`])
  await editOnServer(
    done,
    (text) => text.replace(`STATUS:NEEDS-ACTION`, `STATUS:COMPLETED\r\nCOMPLETED:20261008T100000Z`),
  )
  const family = [`SUMMARY:Parent`, `SUMMARY:Child`, `SUMMARY:Grandchild`, `SUMMARY:Done child`]
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  await expect(page.getByRole(`button`, { name: `Grandchild`, exact: true })).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Done child`, exact: true })).toBeVisible()

  await openTask(page, `Parent`)
  await page.getByTestId(`task-delete`).click()
  const question = page.getByTestId(`task-delete-dialog`)
  await expect(question.getByRole(`heading`, { name: `Delete this task and its 3 subtasks?` }))
    .toBeVisible()
  await question.getByRole(`button`, { name: `Delete` }).click()

  await expect(page).toHaveURL(/\/lists\//)
  await expect(page.getByText(`Deleted "Parent" and its 3 subtasks`)).toBeVisible()
  await expect(page.getByRole(`button`, { name: `Child`, exact: true })).toHaveCount(0)
  await expect(page.getByRole(`button`, { name: `Grandchild`, exact: true })).toHaveCount(0)
  await expect.poll(async () => {
    const stored = await readList(list)
    return family.filter((line) => stored.includes(`${line}\r\n`))
  }).toEqual([])
  // The task that is no part of the family is still there.
  expect(await readList(list)).toContain(`SUMMARY:Seeded errand`)

  await page.getByRole(`button`, { name: `Undo` }).click()
  await expect(page.getByRole(`button`, { name: `Grandchild`, exact: true })).toBeVisible()
  await expect.poll(async () => {
    const stored = await readList(list)
    return family.filter((line) => stored.includes(`${line}\r\n`))
  }).toEqual(family)
  expect(await readList(list)).toContain(`RELATED-TO:${child}`)
})

test("a signed-out visit to a page asks for the password and then opens that page", async ({ page }) => {
  await page.goto(`/lists`)
  await expect(page).toHaveURL(/\/sign-in\?next=/)
  await submitPassword(page)
  await expect(page).toHaveURL(/\/lists$/)
  await expect(pageTitle(page)).toHaveText(`Lists`)
})

test("Back from the editor returns to the list with the filters it had", async ({ page }) => {
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  // Only the query changes here: the path stays the list's.
  await page.getByTestId(`sort`).selectOption({ label: `Title` })
  await expect(page).toHaveURL(/sort=title/)

  await openTask(page, `Seeded errand`)
  await expect(page.getByTestId(`task-title`)).toHaveValue(`Seeded errand`)
  await page.getByTestId(`task-back`).click()

  await expect(page).toHaveURL(/sort=title/)
})

test("a row deleted from the keyboard leaves the focus on Undo, and Enter brings it back", async ({ page }) => {
  await signIn(page)
  const slug = new URL(list.calendarUrl).pathname.split(`/`).filter(Boolean).at(-1)!
  await page.goto(`/lists/${encodeURIComponent(slug)}`)
  const row = page.getByRole(`button`, { name: `Seeded errand`, exact: true })
  await row.focus()
  const remove = page.getByRole(`button`, { name: `Delete Seeded errand`, exact: true })
  await remove.focus()
  await page.keyboard.press(`Enter`)

  await expect(page.getByRole(`button`, { name: `Undo` })).toBeFocused()
  await page.keyboard.press(`Enter`)

  await expect(row).toBeVisible()
  await expect.poll(async () => await readList(list)).toContain(`SUMMARY:Seeded errand`)
})
