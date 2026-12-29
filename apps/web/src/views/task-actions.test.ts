/// <reference lib="deno.ns" />
import "fake-indexeddb/auto"
import { expect } from "@std/expect"
import { LIST_HREF, task as fixture } from "@tasks/fixtures/tasksorg.ts"
import { CALDAV_PATHS } from "@api/caldav.ts"
import { TaskStatus } from "@spy4x/time/ical-tasks-model"
import { getOutbox } from "../state/outbox.ts"
import { refresh } from "../state/sync.ts"
import { tasks } from "../state/tasks.ts"
import { error, setBrowserOnline, withApp } from "../state/testing.ts"
import type { FakeServer } from "../state/testing.ts"
import { toasts } from "../state/toasts.ts"
import {
  completeWithUndo,
  deleteWithUndo,
  moveUnder,
  renameTask,
  reorderInList,
} from "./task-actions.ts"

const HREF = `${LIST_HREF}one.ics`

async function start(server: FakeServer) {
  toasts.clear()
  server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
  server.seed(HREF, LIST_HREF, fixture(`1`, `Buy milk`, [`X-VENDOR:keep me`]))
  await refresh()
  return tasks.value[0]
}

function lastToast() {
  const toast = toasts.list.value.at(-1)
  if (!toast) throw new Error(`no toast was shown`)
  return toast
}

Deno.test(`completing a task shows a toast whose Undo puts the task back on the server`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    await completeWithUndo(task, true)
    expect(server.objects.get(HREF)!.ics).toContain(`STATUS:COMPLETED`)
    const toast = lastToast()
    expect(toast.body).toBe(`Completed "Buy milk"`)
    expect(toast.action?.label).toBe(`Undo`)

    await toast.action!.onAction()

    expect(server.objects.get(HREF)!.ics).toBe(task.ics)
    expect(lastToast().body).toBe(`Undone`)
    expect(tasks.value[0].status).toBe(task.status)
  })
})

Deno.test(`undoing a completion after someone changed the task elsewhere says so and keeps their change`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    await completeWithUndo(task, true)
    const toast = lastToast()
    const theirs = server.objects.get(HREF)!.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Their title`)
    server.seed(HREF, LIST_HREF, theirs)

    await toast.action!.onAction()

    expect(server.objects.get(HREF)!.ics).toBe(theirs)
    expect(lastToast().body).toContain(`changed`)
  })
})

Deno.test(`completing a task while offline queues it, and Undo takes it back before anything is sent`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    setBrowserOnline(false)
    await completeWithUndo(task, true)
    expect(tasks.value[0].status).toBe(TaskStatus.Completed)
    const toast = lastToast()
    expect(toast.body).toBe(`Completed "Buy milk"`)

    await toast.action!.onAction()

    expect(lastToast().body).toBe(`Undone`)
    expect(tasks.value[0].status).toBe(task.status)
    setBrowserOnline(true)
    await getOutbox().flush()
    expect(server.count(`PUT`, CALDAV_PATHS.object)).toBe(0)
    expect(server.objects.get(HREF)!.ics).toBe(task.ics)
  })
})

Deno.test(`deleting a task while offline hides it, and Undo brings it back without the server hearing of it`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    setBrowserOnline(false)
    expect(await deleteWithUndo(task)).toBe(true)
    expect(tasks.value).toEqual([])

    await lastToast().action!.onAction()

    expect(lastToast().body).toBe(`Restored`)
    expect(tasks.value.map((t) => t.title)).toEqual([`Buy milk`])
    setBrowserOnline(true)
    await getOutbox().flush()
    expect(server.count(`DELETE`, CALDAV_PATHS.object)).toBe(0)
    expect(server.count(`POST`, CALDAV_PATHS.objects)).toBe(0)
    expect(server.objects.has(HREF)).toBe(true)
  })
})

Deno.test(`deleting a task shows a toast whose Undo creates it again with its unknown properties`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    expect(await deleteWithUndo(task)).toBe(true)
    expect(server.objects.has(HREF)).toBe(false)
    expect(tasks.value).toEqual([])
    const toast = lastToast()
    expect(toast.body).toBe(`Deleted "Buy milk"`)

    await toast.action!.onAction()

    const restored = [...server.objects.values()].map((o) => o.ics)
    expect(restored.length).toBe(1)
    expect(restored[0]).toContain(`SUMMARY:Buy milk`)
    expect(restored[0]).toContain(`X-VENDOR:keep me`)
    expect(tasks.value.map((t) => t.title)).toEqual([`Buy milk`])
  })
})

const href = (uid: string): string => `${LIST_HREF}${uid}.ics`

/** A parent with an open subtask and a completed one the server lists only when asked. */
async function startFamily(server: FakeServer) {
  toasts.clear()
  server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
  server.seed(href(`p`), LIST_HREF, fixture(`p`, `Parent`))
  server.seed(href(`a`), LIST_HREF, fixture(`a`, `Alpha`, [`RELATED-TO:p`]))
  server.seed(
    href(`d`),
    LIST_HREF,
    fixture(`d`, `Done`, [`RELATED-TO:p`, `STATUS:COMPLETED`, `COMPLETED:20261001T100000Z`]),
    true,
  )
  await refresh()
  return tasks.value.find((task) => task.uid === `p`)!
}

Deno.test(`deleting a task with subtasks says how many went, and Undo puts every one back`, async () => {
  await withApp(async (server) => {
    const parent = await startFamily(server)
    const before = new Map([...server.objects].map(([at, object]) => [at, object.ics]))

    expect(await deleteWithUndo(parent)).toBe(true)

    expect(server.objects.size).toBe(0)
    expect(tasks.value).toEqual([])
    const toast = lastToast()
    expect(toast.body).toBe(`Deleted "Parent" and its 2 subtasks`)

    await toast.action!.onAction()

    expect(lastToast().body).toBe(`Restored`)
    expect(new Map([...server.objects].map(([at, object]) => [at, object.ics]))).toEqual(before)
  })
})

Deno.test(`a completed subtask the device never loaded is fetched and deleted with its parent`, async () => {
  await withApp(async (server) => {
    const parent = await startFamily(server)
    expect(tasks.value.some((task) => task.title === `Done`)).toBe(false)

    expect(await deleteWithUndo(parent)).toBe(true)

    expect(server.objects.has(href(`d`))).toBe(false)
  })
})

Deno.test(`deleting a task with one subtask offline hides both, and Undo brings both back without the server hearing of it`, async () => {
  await withApp(async (server) => {
    const parent = await startFamily(server)
    setBrowserOnline(false)
    server.down = true
    expect(await deleteWithUndo(parent)).toBe(true)
    expect(tasks.value).toEqual([])
    expect(lastToast().body).toBe(`Deleted "Parent" and its subtask`)

    await lastToast().action!.onAction()

    expect(tasks.value.map((t) => t.title).sort()).toEqual([`Alpha`, `Parent`])
    server.down = false
    setBrowserOnline(true)
    await getOutbox().flush()
    expect(server.count(`DELETE`, CALDAV_PATHS.object)).toBe(0)
    expect(server.objects.size).toBe(3)
  })
})

Deno.test(`a subtask the server refuses to delete stays, with the reason, and the page is left`, async () => {
  await withApp(async (server) => {
    const parent = await startFamily(server)
    // Alpha changes on the server after this device last read it: just before its delete arrives.
    const handle = server.handle.bind(server)
    let changed = false
    server.handle = (request) => {
      if (request.method === `DELETE` && !changed) {
        changed = true
        server.objects.set(href(`a`), {
          ...server.objects.get(href(`a`))!,
          etag: server.nextEtag(),
        })
      }
      return handle(request)
    }

    expect(await deleteWithUndo(parent)).toBe(true)

    const shown = toasts.list.value.map((toast) => toast.body)
    expect(shown).toContain(`1 of 3 tasks were not deleted. Message for conflict`)
    expect(shown).toContain(`Deleted "Parent" and its subtask`)
    expect([...server.objects.keys()]).toEqual([href(`a`)])
  })
})

Deno.test(`a delete the server refuses shows the reason and no Undo`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    server.seed(HREF, LIST_HREF, task.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Elsewhere`))
    expect(await deleteWithUndo(task)).toBe(false)
    expect(lastToast().action).toBeUndefined()
    expect(server.objects.has(HREF)).toBe(true)
  })
})

Deno.test(`dragging a task writes its new position to the server and leaves the other tasks' text alone`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    const hrefs = [`one`, `two`, `three`].map((name) => `${LIST_HREF}${name}.ics`)
    hrefs.forEach((href, index) =>
      server.seed(
        href,
        LIST_HREF,
        fixture(`${index}`, `Task ${index}`, [`X-APPLE-SORT-ORDER:${(index + 1) * 100}`]),
      )
    )
    await refresh()
    const siblings = tasks.value.toSorted((a, b) => a.sortOrder! - b.sortOrder!)
    const before = hrefs.map((href) => server.objects.get(href)!.ics)

    const saved = await reorderInList(LIST_HREF, siblings[2], siblings, 0, `UTC`)

    expect(saved).toBe(true)
    const after = hrefs.map((href) => server.objects.get(href)!.ics)
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
    expect(after[2]).toContain(`SUMMARY:Task 2`)
    expect(Number(after[2].match(/X-APPLE-SORT-ORDER:(-?\d+)/)![1])).toBeLessThan(100)
  })
})

Deno.test(`a drag whose write fails shows why`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(`${LIST_HREF}a.ics`, LIST_HREF, fixture(`a`, `A`, [`X-APPLE-SORT-ORDER:5`]))
    server.seed(`${LIST_HREF}b.ics`, LIST_HREF, fixture(`b`, `B`, [`X-APPLE-SORT-ORDER:6`]))
    await refresh()
    const siblings = tasks.value.toSorted((x, y) => x.sortOrder! - y.sortOrder!)
    const gone = { ...siblings[0], href: `${LIST_HREF}missing.ics`, etag: `"stale"` }

    const saved = await reorderInList(LIST_HREF, gone, [gone, siblings[1]], 1, `UTC`)

    expect(saved).toBe(false)
    expect(lastToast().body).toMatch(/^Could not save the new order/)
  })
})

/** Seeds Alpha, Bravo, Hidden, Charlie and Delta with sort orders 10 to 14, one per object. */
function seedFive(server: FakeServer, hidden: string[]) {
  server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
  const names = [`Alpha`, `Bravo`, `Hidden`, `Charlie`, `Delta`]
  names.forEach((name, index) => {
    const lines = [`X-APPLE-SORT-ORDER:${10 + index}`]
    const done = name === `Hidden` && hidden.includes(`completed`)
    if (done) lines.push(`STATUS:COMPLETED`)
    server.seed(`${LIST_HREF}${name}.ics`, LIST_HREF, fixture(name, name, lines), done)
  })
}

/** The titles in the order the server now holds them. */
function serverOrder(server: FakeServer) {
  return [...server.objects.values()]
    .map(({ ics }) => ({
      title: ics.match(/SUMMARY:(.*)/)![1].trim(),
      order: Number(ics.match(/X-APPLE-SORT-ORDER:(-?\d+)/)![1]),
    }))
    .toSorted((a, b) => a.order - b.order)
    .map(({ title }) => title)
}

Deno.test(`a drag counts the list's loaded tasks that are not shown, so a hidden one keeps its place`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    seedFive(server, [])
    await refresh()
    const visible = tasks.value
      .filter((task) => task.title !== `Hidden`)
      .toSorted((a, b) => a.sortOrder! - b.sortOrder!)

    expect(await reorderInList(LIST_HREF, visible[3], visible, 1, `UTC`)).toBe(true)

    expect(serverOrder(server)).toEqual([`Alpha`, `Delta`, `Bravo`, `Hidden`, `Charlie`])
  })
})

Deno.test(`the first drag in a list loads its completed tasks, so a completed one keeps its place`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    seedFive(server, [`completed`])
    await refresh()
    expect(tasks.value.some((task) => task.title === `Hidden`)).toBe(false)
    const visible = tasks.value.toSorted((a, b) => a.sortOrder! - b.sortOrder!)

    expect(await reorderInList(LIST_HREF, visible[3], visible, 1, `UTC`)).toBe(true)

    expect(serverOrder(server)).toEqual([`Alpha`, `Delta`, `Bravo`, `Hidden`, `Charlie`])
  })
})

Deno.test(`dropping a task on another nests it there, Undo moves it back, and a loop is refused`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(HREF, LIST_HREF, fixture(`1`, `Buy milk`))
    server.seed(`${LIST_HREF}two.ics`, LIST_HREF, fixture(`2`, `Groceries`))
    await refresh()
    const milk = tasks.value.find((task) => task.title === `Buy milk`)!
    const groceries = tasks.value.find((task) => task.title === `Groceries`)!

    await moveUnder(LIST_HREF, milk, groceries, [], 0, `UTC`)
    expect(server.objects.get(HREF)!.ics).toContain(`RELATED-TO`)
    expect(tasks.value.find((task) => task.uid === milk.uid)!.parentUid).toBe(groceries.uid)
    const toast = lastToast()
    expect(toast.body).toBe(`Moved "Buy milk" under "Groceries"`)

    // Groceries under its own subtask would be a loop.
    const nested = tasks.value.find((task) => task.uid === milk.uid)!
    await moveUnder(LIST_HREF, groceries, nested, [], 0, `UTC`)
    expect(lastToast().body).toContain(`own subtasks`)

    await toast.action!.onAction()
    expect(server.objects.get(HREF)!.ics).not.toContain(`RELATED-TO`)
    expect(tasks.value.find((task) => task.uid === milk.uid)!.parentUid).toBeUndefined()
  })
})

Deno.test(`taking a subtask out to the top level writes both its parent and its place`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(`${LIST_HREF}a.ics`, LIST_HREF, fixture(`a`, `Alpha`, [`X-APPLE-SORT-ORDER:10`]))
    server.seed(`${LIST_HREF}b.ics`, LIST_HREF, fixture(`b`, `Bravo`, [`X-APPLE-SORT-ORDER:11`]))
    server.seed(
      `${LIST_HREF}c.ics`,
      LIST_HREF,
      fixture(`c`, `Charlie`, [`X-APPLE-SORT-ORDER:12`, `RELATED-TO:a`]),
    )
    await refresh()
    const find = (title: string) => tasks.value.find((task) => task.title === title)!

    await moveUnder(LIST_HREF, find(`Charlie`), undefined, [find(`Alpha`), find(`Bravo`)], 1, `UTC`)

    expect(server.objects.get(`${LIST_HREF}c.ics`)!.ics).not.toContain(`RELATED-TO`)
    expect(serverOrder(server)).toEqual([`Alpha`, `Charlie`, `Bravo`])
    expect(lastToast().body).toBe(`Moved "Charlie" out to the top level`)
  })
})

/** Seeds tasks `[uid, title, extra lines]` in the one list and returns a finder by title. */
async function seedList(server: FakeServer, rows: [string, string, string[]?][]) {
  toasts.clear()
  server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
  for (const [uid, title, lines] of rows) {
    server.seed(`${LIST_HREF}${uid}.ics`, LIST_HREF, fixture(uid, title, lines))
  }
  await refresh()
  return (title: string) => tasks.value.find((task) => task.title === title)!
}

const at = (uid: string) => `${LIST_HREF}${uid}.ics`

/** Changes a task "from the phone": the server's text gains `lines`, under a new etag. */
function phone(server: FakeServer, uid: string, title: string, lines: string[]) {
  server.seed(at(uid), LIST_HREF, fixture(uid, title, lines))
  // A new marker, so a refresh reads the list again.
  server.calendarList[0].changeMarker += `+`
}

const serverText = (server: FakeServer) =>
  new Map([...server.objects].map(([href, object]) => [href, object.ics]))

Deno.test(`a move does not overwrite the parent another device gave the task meanwhile`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, [[`1`, `Milk`], [`2`, `Groceries`], [`3`, `Errand`]])
    const milk = find(`Milk`)
    phone(server, `1`, `Milk`, [`RELATED-TO:3`])
    const theirs = server.objects.get(at(`1`))!.ics

    await moveUnder(LIST_HREF, milk, find(`Groceries`), [], 0, `UTC`)

    expect(server.objects.get(at(`1`))!.ics).toBe(theirs)
    expect(tasks.value.find((task) => task.uid === `1`)!.parentUid).toBe(`3`)
    expect(toasts.list.value.map((toast) => toast.body)).toEqual([
      `This task was moved elsewhere. Your move was not saved.`,
    ])
  })
})

Deno.test(`Undo of a move leaves a later move from another device alone`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, [[`1`, `Milk`], [`2`, `Groceries`], [`3`, `Errand`]])
    await moveUnder(LIST_HREF, find(`Milk`), find(`Groceries`), [], 0, `UTC`)
    const toast = lastToast()
    phone(server, `1`, `Milk`, [`RELATED-TO:3`])
    await refresh()
    const theirs = serverText(server)

    await toast.action!.onAction()

    expect(serverText(server)).toEqual(theirs)
    expect(lastToast().body).toContain(`moved elsewhere`)
  })
})

Deno.test(`Undo of a move never makes two tasks each other's subtask`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, [[`p`, `Parent`], [`a`, `Alpha`, [`RELATED-TO:p`]]])
    await moveUnder(LIST_HREF, find(`Alpha`), undefined, [find(`Parent`)], 1, `UTC`)
    const toast = lastToast()
    phone(server, `p`, `Parent`, [`RELATED-TO:a`])
    await refresh()

    await toast.action!.onAction()

    expect(server.objects.get(at(`a`))!.ics).not.toContain(`RELATED-TO`)
    expect(lastToast().body).toBe(`Could not move back: "Parent" is now one of its subtasks.`)
  })
})

Deno.test(`Undo of a move acts on the list it was made in, not on a task with the same UID`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    const other = `/cal/other/`
    server.calendarList = [
      { href: other, displayName: `Copy`, changeMarker: `c1` },
      { href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` },
    ]
    server.seed(`${other}1.ics`, other, fixture(`1`, `Milk`))
    server.seed(at(`1`), LIST_HREF, fixture(`1`, `Milk`))
    server.seed(at(`2`), LIST_HREF, fixture(`2`, `Groceries`))
    await refresh()
    const here = (uid: string) =>
      tasks.value.find((task) => task.uid === uid && task.listHref === LIST_HREF)!

    await moveUnder(LIST_HREF, here(`1`), here(`2`), [], 0, `UTC`)
    await lastToast().action!.onAction()

    expect(server.objects.get(at(`1`))!.ics).not.toContain(`RELATED-TO`)
    expect(lastToast().body).toBe(`Moved back`)
  })
})

/** Alpha (10) with Charlie (12) under it, and Bravo (11). */
const nested: [string, string, string[]][] = [
  [`a`, `Alpha`, [`X-APPLE-SORT-ORDER:10`]],
  [`b`, `Bravo`, [`X-APPLE-SORT-ORDER:11`]],
  [`c`, `Charlie`, [`X-APPLE-SORT-ORDER:12`, `RELATED-TO:a`]],
]

Deno.test(`Undo of a move puts the task back in its old place in the order`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, nested)
    const orders = () =>
      [`a`, `b`, `c`].map((uid) =>
        /X-APPLE-SORT-ORDER:(-?\d+)/.exec(server.objects.get(at(uid))!.ics)![1]
      )

    await moveUnder(LIST_HREF, find(`Charlie`), undefined, [find(`Alpha`), find(`Bravo`)], 1, `UTC`)
    expect(orders()).not.toEqual([`10`, `11`, `12`])
    await lastToast().action!.onAction()

    expect(orders()).toEqual([`10`, `11`, `12`])
    expect(server.objects.get(at(`c`))!.ics).toContain(`RELATED-TO`)
  })
})

Deno.test(`a move whose new place cannot be saved says so instead of plain success`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, nested)
    let puts = 0
    // The first write is the new parent; the list turns read-only before the position is written.
    server.beforePut = () => {
      if (++puts === 2) server.readOnly.add(LIST_HREF)
    }

    await moveUnder(LIST_HREF, find(`Charlie`), undefined, [find(`Alpha`), find(`Bravo`)], 1, `UTC`)

    expect(toasts.list.value.map((toast) => toast.body)).toEqual([
      `Moved "Charlie" out to the top level, but the new order was not saved: ` +
      `Message for caldav_forbidden`,
    ])
    expect(lastToast().action?.label).toBe(`Undo`)
  })
})

Deno.test(`a task cannot go under its own subtask hidden behind a completed one`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(at(`p`), LIST_HREF, fixture(`p`, `Parent`))
    server.seed(
      at(`d`),
      LIST_HREF,
      fixture(`d`, `Done`, [`RELATED-TO:p`, `STATUS:COMPLETED`, `COMPLETED:20261001T100000Z`]),
      true,
    )
    server.seed(at(`g`), LIST_HREF, fixture(`g`, `Grandchild`, [`RELATED-TO:d`]))
    await refresh()
    const find = (title: string) => tasks.value.find((task) => task.title === title)!

    await moveUnder(LIST_HREF, find(`Parent`), find(`Grandchild`), [], 0, `UTC`)

    expect(server.objects.get(at(`p`))!.ics).not.toContain(`RELATED-TO`)
    expect(lastToast().body).toContain(`own subtasks`)
  })
})

Deno.test(`a move made offline is queued and reaches the server once back online`, async () => {
  await withApp(async (server) => {
    const find = await seedList(server, [[`1`, `Milk`], [`2`, `Groceries`]])
    setBrowserOnline(false)

    await moveUnder(LIST_HREF, find(`Milk`), find(`Groceries`), [], 0, `UTC`)
    expect(tasks.value.find((task) => task.uid === `1`)!.parentUid).toBe(`2`)
    expect(server.count(`PUT`, CALDAV_PATHS.object)).toBe(0)

    setBrowserOnline(true)
    await getOutbox().flush()
    expect(server.objects.get(at(`1`))!.ics).toContain(`RELATED-TO`)
  })
})

Deno.test(`a rename that meets another device's title keeps what was typed and can save it`, async () => {
  await withApp(async (server) => {
    const task = await start(server)
    server.seed(HREF, LIST_HREF, task.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Their title`))

    await renameTask(task, `My title`)

    const toast = lastToast()
    expect(toast.body).toBe(
      `This task was renamed "Their title" elsewhere. Your title "My title" is not saved.`,
    )
    expect(toast.duration).toBe(0)
    expect(toast.action?.label).toBe(`Keep my title`)

    await toast.action!.onAction()

    expect(server.objects.get(HREF)!.ics).toContain(`SUMMARY:My title`)
    expect(server.objects.get(HREF)!.ics).toContain(`X-VENDOR:keep me`)
  })
})

Deno.test(`Undo of a delete restores every task it can and names the one it could not`, async () => {
  await withApp(async (server) => {
    const parent = await startFamily(server)
    await deleteWithUndo(parent)
    const undoToast = lastToast()
    // The parent is created first: its create is the one refused.
    server.next = error(400, `bad_request`)

    await undoToast.action!.onAction()

    expect([...server.objects.keys()].toSorted()).toEqual([href(`a`), href(`d`)])
    expect(lastToast().body).toBe(
      `Restored 2 of 3 tasks. Could not restore "Parent": Message for bad_request`,
    )
    expect(lastToast().duration).toBe(0)
  })
})
