/// <reference lib="deno.ns" />
import "fake-indexeddb/auto"
import { expect } from "@std/expect"
import { act } from "preact/test-utils"
import { memoryLocation } from "wouter-preact/memory-location"
import { Route, Router } from "wouter-preact"
import { LIST_HREF, task as fixture } from "@tasks/fixtures/tasksorg.ts"
import { must } from "@ui/mount.test.tsx"
import { onPage } from "./on-page.test.tsx"
import { refresh } from "../state/sync.ts"
import { conflicts } from "../state/conflicts.ts"
import { getOutbox, movesDone } from "../state/outbox.ts"
import { saveTask, tasks } from "../state/tasks.ts"
import { addTask } from "../state/task-writes.ts"
import { error, setBrowserOnline, withApp } from "../state/testing.ts"
import { toasts } from "../state/toasts.ts"
import type { FakeServer } from "../state/testing.ts"
import { listPath, ROUTES, taskPath } from "../routes.ts"
import { TaskEditorView } from "./TaskEditorView.tsx"
import { rememberPage } from "../state/return-page.ts"

const HREF = `${LIST_HREF}one.ics`

async function start(server: FakeServer, rest: string[] = []) {
  server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
  server.seed(HREF, LIST_HREF, fixture(`1`, `Buy milk`, rest))
  await refresh()
}

function editor(uid = `1`) {
  const { hook } = memoryLocation({ path: taskPath({ uid }) })
  return (
    <Router hook={hook}>
      <Route path={ROUTES.task}>
        <TaskEditorView />
      </Route>
    </Router>
  )
}

const e2e = <T extends Element>(root: ParentNode, name: string) =>
  must<T>(root, `[data-e2e="${name}"]`)

async function type(root: ParentNode, name: string, value: string) {
  const input = e2e<HTMLInputElement>(root, name)
  await act(() => {
    input.value = value
    input.dispatchEvent(
      new (input.ownerDocument.defaultView!.Event as typeof Event)(`input`, { bubbles: true }),
    )
  })
}

async function press(root: ParentNode, name: string) {
  const button = e2e<HTMLElement>(root, name)
  await act(async () => {
    button.click()
    // `EnhancedForm` calls `onSubmit` one microtask after the submit event.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  await settled()
}

/** Lets the save finish: the fake server and the fake IndexedDB answer on later ticks. */
async function settled() {
  for (let i = 0; i < 20; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
}

Deno.test(`the editor opens a task whose UID holds @ / ? # + or a percent sign`, async () => {
  const uids = [
    `at@example.com`,
    `sl/ash`,
    `que?stion`,
    `ha#sh`,
    `plus+sign`,
    `per%cent`,
    // Reads like an escaped `@`, and is a different task from `a@b`.
    `a%40b`,
  ]
  await withApp(async (server) => {
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    uids.forEach((uid, index) =>
      server.seed(`${LIST_HREF}${index}.ics`, LIST_HREF, fixture(uid, `Task ${uid}`))
    )
    server.seed(`${LIST_HREF}decoded.ics`, LIST_HREF, fixture(`a@b`, `Task a@b`))
    await refresh()
    for (const uid of uids) {
      await onPage(editor(uid), ({ root }) => {
        expect(e2e<HTMLInputElement>(root, `task-title`).value).toBe(`Task ${uid}`)
        return Promise.resolve()
      })
    }
  })
})

Deno.test(`the editor lists a reminder at a fixed moment in the browser's zone`, async () => {
  const resolved = Intl.DateTimeFormat.prototype.resolvedOptions
  // The zone the person's browser reports; the test machine's own zone must not matter.
  Intl.DateTimeFormat.prototype.resolvedOptions = function () {
    return { ...resolved.call(this), timeZone: `Asia/Ho_Chi_Minh` }
  }
  try {
    await withApp(async (server) => {
      await start(server, [
        `BEGIN:VALARM`,
        `ACTION:DISPLAY`,
        `DESCRIPTION:Reminder`,
        `TRIGGER;VALUE=DATE-TIME:20261010T080000Z`,
        `END:VALARM`,
      ])
      await onPage(editor(), ({ root }) => {
        // 08:00 UTC is 15:00 in Ho Chi Minh City.
        expect(must(root, `#task-reminders-heading`).parentElement?.textContent).toContain(`15:00`)
        return Promise.resolve()
      })
    })
  } finally {
    Intl.DateTimeFormat.prototype.resolvedOptions = resolved
  }
})

Deno.test(`Keep mine after a conflict sends the form as it stands now, not as it collided`, async () => {
  await withApp(async (server) => {
    await start(server)
    const stored = server.objects.get(HREF)!
    await onPage(editor(), async ({ root }) => {
      await type(root, `task-title`, `Buy oat milk`)
      // Another client renames the task before Save, so the same field has changed on both sides.
      server.objects.set(HREF, {
        ...stored,
        etag: server.nextEtag(),
        ics: stored.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Buy cheese`),
      })
      await press(root, `task-save`)
      expect(tasks.value[0].title).toBe(`Buy cheese`)
      // The dialog is open and the form still holds what was typed. Retyping changes it.
      await type(root, `task-title`, `Final title`)

      await press(root, `task-conflict-keep-mine`)

      const onServer = server.objects.get(HREF)!.ics
      expect(onServer).toContain(`SUMMARY:Final title`)
      expect(onServer).not.toContain(`SUMMARY:Buy oat milk`)
    })
  })
})

async function choose(root: ParentNode, name: string, value: string) {
  const select = e2e<HTMLSelectElement>(root, name)
  await act(() => {
    select.value = value
    select.dispatchEvent(
      new (select.ownerDocument.defaultView!.Event as typeof Event)(`change`, { bubbles: true }),
    )
  })
}

const DUE = `DUE;VALUE=DATE:20261012`

Deno.test(`a repeat and a reminder set in the editor reach the server, and removing them takes them away`, async () => {
  await withApp(async (server) => {
    await start(server, [DUE, `X-KEEP:still here`])
    await onPage(editor(), async ({ root }) => {
      await choose(root, `task-repeat-freq`, `2`)
      await choose(root, `task-reminders-unit`, `H`)
      await type(root, `task-reminders-amount`, `1`)
      await press(root, `task-reminder-add`)
      await press(root, `task-save`)
    })
    const written = server.objects.get(HREF)!.ics
    expect(written).toContain(`RRULE:FREQ=WEEKLY;INTERVAL=1`)
    expect(written).toContain(`TRIGGER;RELATED=END:-PT1H`)
    // The reminder Tasks.org wrote and the property this app does not know are still there.
    expect(written).toContain(`TRIGGER;RELATED=END:PT0S`)
    expect(written).toContain(`X-KEEP:still here`)

    await onPage(editor(), async ({ root }) => {
      expect(e2e<HTMLSelectElement>(root, `task-repeat-freq`).value).toBe(`2`)
      expect(root.querySelectorAll(`[data-e2e="task-reminder"]`)).toHaveLength(2)
      await choose(root, `task-repeat-freq`, `none`)
      for (let left = 2; left > 0; left--) await press(root, `task-reminder-remove`)
      await press(root, `task-save`)
    })
    const cleared = server.objects.get(HREF)!.ics
    expect(cleared).not.toContain(`RRULE`)
    expect(cleared).not.toContain(`VALARM`)
    expect(cleared).toContain(`X-KEEP:still here`)
  })
})

Deno.test(`counting from the day of completion is written into the task, shown when it is opened again, and taken out by picking the due date again`, async () => {
  await withApp(async (server) => {
    await start(server, [DUE, `X-KEEP:still here`])
    const pick = (root: ParentNode, value: string) =>
      act(() => must<HTMLInputElement>(root, `input[name="repeat-from"][value="${value}"]`).click())
    await onPage(editor(), async ({ root }) => {
      await choose(root, `task-repeat-freq`, `2`)
      await pick(root, `2`)
      await press(root, `task-save`)
    })
    const written = server.objects.get(HREF)!.ics
    expect(written).toContain(`RRULE:FREQ=WEEKLY;INTERVAL=1`)
    expect(written).toContain(`X-REPEAT-FROM:COMPLETION`)
    expect(written).toContain(`X-KEEP:still here`)

    // Opened again it shows the saved choice, and saving it untouched sends nothing new.
    await onPage(editor(), async ({ root }) => {
      expect(must<HTMLInputElement>(root, `input[name="repeat-from"][value="2"]`).checked).toBe(
        true,
      )
      await press(root, `task-save`)
    })
    expect(server.objects.get(HREF)!.ics).toBe(written)

    await onPage(editor(), async ({ root }) => {
      await pick(root, `1`)
      await press(root, `task-save`)
    })
    const fromDue = server.objects.get(HREF)!.ics
    expect(fromDue).toContain(`RRULE:FREQ=WEEKLY;INTERVAL=1`)
    expect(fromDue).not.toContain(`X-REPEAT-FROM`)

    await onPage(editor(), async ({ root }) => {
      await pick(root, `2`)
      await press(root, `task-save`)
    })
    expect(server.objects.get(HREF)!.ics).toContain(`X-REPEAT-FROM:COMPLETION`)
    await onPage(editor(), async ({ root }) => {
      await choose(root, `task-repeat-freq`, `none`)
      await press(root, `task-save`)
    })
    const cleared = server.objects.get(HREF)!.ics
    expect(cleared).not.toContain(`RRULE`)
    expect(cleared).not.toContain(`X-REPEAT-FROM`)
    expect(cleared).toContain(`X-KEEP:still here`)
  })
})

Deno.test(`a repeat changed on both sides is a conflict, and Keep mine writes the repeat from the form`, async () => {
  await withApp(async (server) => {
    await start(server, [DUE, `RRULE:FREQ=DAILY;INTERVAL=1`])
    const stored = server.objects.get(HREF)!
    await onPage(editor(), async ({ root }) => {
      await choose(root, `task-repeat-freq`, `3`)
      server.objects.set(HREF, {
        ...stored,
        etag: server.nextEtag(),
        ics: stored.ics.replace(`RRULE:FREQ=DAILY;INTERVAL=1`, `RRULE:FREQ=YEARLY;INTERVAL=1`),
      })
      await press(root, `task-save`)
      expect(server.objects.get(HREF)!.ics).toContain(`FREQ=YEARLY`)
      await press(root, `task-conflict-keep-mine`)
      expect(server.objects.get(HREF)!.ics).toContain(`RRULE:FREQ=MONTHLY;INTERVAL=1`)
    })
  })
})

Deno.test(`a repeat set here is kept when another client changed only the title`, async () => {
  await withApp(async (server) => {
    await start(server, [DUE])
    const stored = server.objects.get(HREF)!
    await onPage(editor(), async ({ root }) => {
      await choose(root, `task-repeat-freq`, `1`)
      server.objects.set(HREF, {
        ...stored,
        etag: server.nextEtag(),
        ics: stored.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Buy cheese`),
      })
      await press(root, `task-save`)
      const merged = server.objects.get(HREF)!.ics
      expect(merged).toContain(`SUMMARY:Buy cheese`)
      expect(merged).toContain(`RRULE:FREQ=DAILY;INTERVAL=1`)
    })
  })
})

Deno.test(`a save made while an earlier change of the task waits for a choice says it is saved on this device only`, async () => {
  await withApp(async (server) => {
    await start(server)
    const stored = server.objects.get(HREF)!
    // An edit made offline meets a change from another device: it waits in the sync bar.
    setBrowserOnline(false)
    await saveTask(tasks.value[0], { notes: `My notes` })
    server.objects.set(HREF, {
      ...stored,
      etag: server.nextEtag(),
      ics: stored.ics.replace(`SUMMARY:Buy milk`, `SUMMARY:Buy cheese`),
    })
    setBrowserOnline(true)
    await getOutbox().flush()
    expect(conflicts.value.length).toBe(1)
    const shown = toasts.list.value.length

    await onPage(editor(), async ({ root }) => {
      await type(root, `task-title`, `Buy oat milk`)
      await press(root, `task-save`)
    })

    const added = toasts.list.value.slice(shown)
    for (const toast of added) toasts.remove(toast.id)
    expect(added.map((toast) => [toast.type, toast.body])).toEqual([
      [
        `warning`,
        `Saved on this device only. This task waits for your choice at the top of the page.`,
      ],
    ])
    expect(server.objects.get(HREF)!.ics).not.toContain(`Buy oat milk`)
  })
})

Deno.test(`Save from an editor that was open while its task moved to a new file name leaves the task that held the name as it was`, async () => {
  await withApp(async (server) => {
    await start(server)
    const other = { ...server.objects.get(HREF)! }
    // A task added offline whose file name, `one.ics`, the server's "Buy milk" already holds.
    setBrowserOnline(false)
    await addTask({ title: `Pay rent` }, { listHref: LIST_HREF }, new Date(), `one`)
    await onPage(editor(`one`), async ({ root }) => {
      await type(root, `task-title`, `Pay rent today`)
      // The network returns: the create is refused and the task is saved under a new file name.
      setBrowserOnline(true)
      await getOutbox().flush()
      await movesDone()
      await settled()

      await press(root, `task-save`)

      expect(server.objects.get(HREF)).toEqual(other)
      const mine = [...server.objects].filter(([href]) => href !== HREF)
      expect(mine.map(([, object]) => object.ics.match(/SUMMARY:.*/)?.[0].trim())).toEqual([
        `SUMMARY:Pay rent today`,
      ])
    })
  })
})

/** The editor and a stand-in for the list page, with every address visited recorded. */
function editorAndList(uid = `1`) {
  const location = memoryLocation({ path: taskPath({ uid }), record: true })
  const ui = (
    <Router hook={location.hook}>
      <Route path={ROUTES.task}>
        <TaskEditorView />
      </Route>
      <Route path={ROUTES.list}>
        <p data-e2e="list-page">The list</p>
      </Route>
    </Router>
  )
  return { ui, history: location.history }
}

/**
 * Holds every DELETE until {@link release}, which answers them one at a time, as a slow server
 * does: with `answer`, or as the fake server would.
 */
function slowDeletes(server: FakeServer, answer?: () => Response) {
  const handle = server.handle.bind(server)
  const held: (() => void)[] = []
  server.handle = (request) =>
    request.method === `DELETE`
      ? new Promise((resolve) => held.push(() => resolve(answer?.() ?? handle(request))))
      : handle(request)
  return {
    held: () => held.length,
    release: async () => {
      // The queue sends its next delete only once the one before it was answered.
      for (let next = held.shift(); next; next = held.shift()) {
        next()
        await settled()
      }
    },
  }
}

/** Deletes the open task through the editor's Delete button and its question, both tasks still stored. */
async function deleteFromEditor(server: FakeServer, root: HTMLElement) {
  await press(root, `task-delete`)
  const dialog = must(root.ownerDocument, `[data-e2e="task-delete-dialog"]`)
  const confirm = [...dialog.querySelectorAll(`button`)].find((b) => b.textContent === `Delete`)
  if (!confirm) throw new Error(`The delete dialog has no Delete button`)
  await act(() => confirm.click())
  await settled()
  expect(server.objects.size).toBe(2)
}

/** Records whether "Not found" was ever on the page while `run` ran. */
async function watchNotFound(window: object, root: HTMLElement, run: () => Promise<void>) {
  let seen = false
  const check = () => void (seen ||= root.textContent?.includes(`Not found`) === true)
  const observer = new (window as unknown as typeof globalThis).MutationObserver(check)
  observer.observe(root, { childList: true, subtree: true, characterData: true })
  try {
    await run()
    check()
  } finally {
    observer.disconnect()
  }
  return seen
}

async function startFamily(server: FakeServer) {
  server.seed(`${LIST_HREF}two.ics`, LIST_HREF, fixture(`2`, `Pour it`, [`RELATED-TO:1`]))
  await start(server)
  expect(tasks.value.length).toBe(2)
}

Deno.test(`deleting a task with subtasks from the editor goes to the list before a slow server answers, and never shows "Not found"`, async () => {
  await withApp(async (server) => {
    await startFamily(server)
    const slow = slowDeletes(server)
    const { ui, history } = editorAndList()
    await onPage(ui, async ({ root, window }) => {
      const seen = await watchNotFound(window, root, async () => {
        await deleteFromEditor(server, root)
        // The server has not answered yet, and the list is already open.
        expect(slow.held()).toBe(1)
        expect(root.querySelector(`[data-e2e="list-page"]`) !== null).toBe(true)
        await slow.release()
      })
      expect(seen).toBe(false)
      expect(server.objects.size).toBe(0)
      // The answer, when it came, moved no one: one step from the editor to the list.
      expect(history).toEqual([taskPath({ uid: `1` }), listPath(LIST_HREF)])
    })
  })
})

Deno.test(`a delete from the editor that the server refuses shows the reason on the list, and the tasks come back`, async () => {
  await withApp(async (server) => {
    await startFamily(server)
    toasts.clear()
    const slow = slowDeletes(server, () => error(412, `conflict`))
    const { ui, history } = editorAndList()
    await onPage(ui, async ({ root }) => {
      await deleteFromEditor(server, root)
      expect(tasks.value).toHaveLength(0)
      await slow.release()
      expect(root.querySelector(`[data-e2e="list-page"]`) !== null).toBe(true)
      expect(history).toEqual([taskPath({ uid: `1` }), listPath(LIST_HREF)])
    })
    expect(toasts.list.value.map((toast) => [toast.type, toast.body])).toEqual([
      [`error`, `Message for conflict`],
    ])
    expect(tasks.value.map((task) => task.title).sort()).toEqual([`Buy milk`, `Pour it`])
    expect(server.objects.size).toBe(2)
  })
})

Deno.test(`the editor lists and counts only the subtasks in the task's own list`, async () => {
  await withApp(async (server) => {
    const second = `/dav/tasks/second/`
    server.calendarList = [
      { href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` },
      { href: second, displayName: `Second`, changeMarker: `c1` },
    ]
    server.seed(HREF, LIST_HREF, fixture(`1`, `Buy milk`))
    server.seed(`${LIST_HREF}near.ics`, LIST_HREF, fixture(`near`, `Near`, [`RELATED-TO:1`]))
    server.seed(`${second}far.ics`, second, fixture(`far`, `Far`, [`RELATED-TO:1`]))
    await refresh()
    expect(tasks.value.length).toBe(3)
    await onPage(editor(), async ({ root }) => {
      const listed = [...root.querySelectorAll(`[data-e2e="task-subtask"]`)]
      expect(listed.map((item) => item.textContent)).toEqual([`Near`])
      await press(root, `task-delete`)
      const dialog = must(root.ownerDocument, `[data-e2e="task-delete-dialog"]`)
      expect(dialog.querySelector(`h2`)?.textContent).toBe(`Delete this task and its 1 subtask?`)
    })
  })
})

Deno.test(`Save returns to the page the editor was opened from, not to the task's own list`, async () => {
  await withApp(async (server) => {
    await start(server)
    const before = `/lists/daily?sort=manual`
    rememberPage(before)
    rememberPage(taskPath({ uid: `1` }))
    const memory = memoryLocation({ path: taskPath({ uid: `1` }), record: true })
    await onPage(
      <Router hook={memory.hook}>
        <Route path={ROUTES.task}>
          <TaskEditorView />
        </Route>
      </Router>,
      async ({ root }) => {
        await type(root, `task-title`, `Buy oat milk`)
        await press(root, `task-save`)
      },
    )
    expect(memory.history.at(-1)).toBe(before)
  })
})
