import { expect, test } from "vitest"
import "fake-indexeddb/auto"
import { act } from "preact/test-utils"
import { memoryLocation } from "wouter-preact/memory-location"
import { Route, Router } from "wouter-preact"
import { Toastr } from "@spy4x/preact-ui/toastr"
import { onPage, until } from "./on-page.test.tsx"
import { type FakeServer, withApp } from "../state/testing.ts"
import { toasts } from "../state/toasts.ts"
import { CALDAV_PATHS } from "@api/caldav.ts"
import { refresh } from "../state/sync.ts"
import { LIST_HREF, task as fixture } from "@tasks/fixtures/tasksorg.ts"
import { ROUTES } from "../routes.ts"
import { ListView } from "./ListView.tsx"

test(`a list page says it is loading while the lists are not known yet`, async () => {
  await withApp(async () => {
    const { hook } = memoryLocation({ path: `/lists/errands` })
    await onPage(
      <Router hook={hook}>
        <Route path={ROUTES.list}>
          <ListView />
        </Route>
      </Router>,
      ({ root }) => {
        const status = root.querySelector(`[role="status"]`)
        expect(status?.textContent).toBe(`Loading list`)
        return Promise.resolve()
      },
    )
  })
})

test(`a list shows every finished task until a shorter period is chosen`, async () => {
  await withApp(async (server) => {
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(
      `${LIST_HREF}old.ics`,
      LIST_HREF,
      [
        `BEGIN:VCALENDAR`,
        `VERSION:2.0`,
        `PRODID:test`,
        `BEGIN:VTODO`,
        `UID:old`,
        `DTSTAMP:20200101T000000Z`,
        `SUMMARY:Long ago`,
        `STATUS:COMPLETED`,
        `COMPLETED:20200101T000000Z`,
        `END:VTODO`,
        `END:VCALENDAR`,
        ``,
      ].join(`\r\n`),
    )
    await refresh()
    const { hook } = memoryLocation({ path: `/lists/errands` })
    await onPage(
      <Router hook={hook}>
        <Route path={ROUTES.list}>
          <ListView />
        </Route>
      </Router>,
      async ({ root }) => {
        await until(() => root.textContent.includes(`Long ago`))
        const range = root.querySelector<HTMLSelectElement>(`[data-e2e="completed-range"]`)
        expect(range?.value).toBe(`all`)
        expect(root.querySelector(`[data-e2e="completed-section"]`)?.textContent).toContain(
          `Long ago`,
        )
      },
    )
  })
})

/** The toasts, which the app draws outside its pages. */
function Toasts() {
  return <Toastr toasts={toasts.list.value} onDismiss={toasts.remove} />
}

test(`a row's Delete asks first only when subtasks go with the task, and says how many`, async () => {
  await withApp(async (server) => {
    toasts.clear()
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(`${LIST_HREF}p.ics`, LIST_HREF, fixture(`p`, `Parent`))
    server.seed(`${LIST_HREF}c.ics`, LIST_HREF, fixture(`c`, `Child`, [`RELATED-TO:p`]))
    server.seed(`${LIST_HREF}l.ics`, LIST_HREF, fixture(`l`, `Leaf`))
    await refresh()
    const { hook } = memoryLocation({ path: `/lists/errands` })
    await onPage(
      <Router hook={hook}>
        <Route path={ROUTES.list}>
          <ListView />
        </Route>
        <Toasts />
      </Router>,
      async ({ root }) => {
        const press = (label: string) =>
          root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
        await until(() => root.querySelector(`[aria-label="Delete Parent"]`) !== null)

        press(`Delete Parent`)
        await until(() => root.querySelector(`[data-e2e="task-delete-dialog"]`) !== null)
        expect(root.querySelector(`[data-e2e="task-delete-dialog"]`)?.textContent).toContain(
          `Delete this task and its 1 subtask?`,
        )
        expect(server.objects.size).toBe(3)

        press(`Delete Leaf`)
        await until(() => !server.objects.has(`${LIST_HREF}l.ics`))
        // Only the leaf went: asking about the parent deleted nothing in the meantime.
        expect(server.objects.size).toBe(2)
        // The focus moves to Undo a moment later, and the page must still be there when it does.
        await until(() => document.activeElement?.matches(`[data-e2e="delete-undo"]`) === true)
      },
    )
  })
})

/** Renames "Milk" in its row, while a sync delivers another device's title to the open field. */
async function renameDuringSync(
  typed: string | null,
  check: (server: FakeServer) => void,
): Promise<void> {
  await withApp(async (server) => {
    toasts.clear()
    const href = `${LIST_HREF}m.ics`
    server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c1` }]
    server.seed(href, LIST_HREF, fixture(`m`, `Milk`))
    await refresh()
    const { hook } = memoryLocation({ path: `/lists/errands` })
    await onPage(
      <Router hook={hook}>
        <Route path={ROUTES.list}>
          <ListView />
        </Route>
      </Router>,
      async ({ root, window }) => {
        await until(() => root.querySelector(`[data-e2e="task-open"]`) !== null)
        root.querySelector<HTMLButtonElement>(`[data-e2e="task-open"]`)!.click()
        await until(() => root.querySelector(`[data-e2e="task-rename"]`) !== null)
        const field = root.querySelector<HTMLInputElement>(`[data-e2e="task-rename"]`)!
        server.calendarList = [{ href: LIST_HREF, displayName: `Errands`, changeMarker: `c2` }]
        server.seed(href, LIST_HREF, fixture(`m`, `Oat milk`))
        await act(() => refresh())
        if (typed !== null) field.value = typed
        field.dispatchEvent(new window.FocusEvent(`blur`) as unknown as Event)
        // A write the blur started reaches the server before a sync started after it ends.
        await act(() => refresh())
        if (typed !== null) await until(() => toasts.list.value.length > 0)
        check(server)
      },
    )
  })
}

test(`a title another device changed while the field was open is not overwritten silently`, async () => {
  await renameDuringSync(`Mine`, (server) => {
    expect(server.objects.get(`${LIST_HREF}m.ics`)!.ics).toContain(`SUMMARY:Oat milk`)
    expect(toasts.list.value.at(-1)?.action?.label).toBe(`Keep my title`)
  })
})

test(`a title field left untouched writes nothing, even when the title changed elsewhere`, async () => {
  await renameDuringSync(null, (server) => {
    expect(server.count(`PUT`, CALDAV_PATHS.object)).toBe(0)
    expect(toasts.list.value).toEqual([])
  })
})
