import { expect, test } from "vitest"
import "fake-indexeddb/auto"
import { act } from "preact/test-utils"
import { isoDateInTz } from "@spy4x/time/tz"
import { LIST_HREF } from "@tasks/fixtures/tasksorg.ts"
import { mount, must } from "@ui/mount.test.tsx"
import { refresh } from "../state/sync.ts"
import { error, withApp } from "../state/testing.ts"
import { toasts } from "../state/toasts.ts"
import { browserZone } from "./clock.ts"
import { until } from "./on-page.test.tsx"
import { SidebarView } from "./SidebarView.tsx"

const PARENT = [
  `BEGIN:VCALENDAR`,
  `VERSION:2.0`,
  `PRODID:test`,
  `BEGIN:VTODO`,
  `UID:groceries`,
  `DTSTAMP:20261001T000000Z`,
  `SUMMARY:Groceries`,
  `STATUS:NEEDS-ACTION`,
  `END:VTODO`,
  `END:VCALENDAR`,
  ``,
].join(`\r\n`)

test(`one Enter on a suggested main task adds the new task under it`, async () => {
  await withApp(async (server) => {
    server.calendarList = [{ href: LIST_HREF, displayName: `Daily`, changeMarker: `c1` }]
    server.seed(`${LIST_HREF}g.ics`, LIST_HREF, PARENT)
    await refresh()
    await mount(
      <SidebarView compact currentPath="/lists/daily" navigate={() => {}} />,
      async ({ root, window }) => {
        const field = must<HTMLTextAreaElement>(root, `[data-e2e="new-task-title"]`)
        const key = (k: string) =>
          act(async () => {
            field.dispatchEvent(
              new window.KeyboardEvent(`keydown`, { key: k, bubbles: true }) as never,
            )
            await new Promise((resolve) => setTimeout(resolve, 50))
          })
        await act(() => {
          field.focus()
          field.value = `Milk / Gro`
          field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as never)
        })
        expect(root.querySelector(`[data-e2e="new-task-parent-menu"]`)).not.toBeNull()
        await key(`Enter`)
        // The field empties once both tasks are stored.
        await until(() => field.value === ``)
        const milk = [...server.objects.values()].map((o) => o.ics).find((ics) =>
          /^SUMMARY:Milk\s*$/m.test(ics)
        )
        expect(milk).toBeDefined()
        expect(milk).toContain(`RELATED-TO`)
        expect(milk).toContain(`groceries`)
      },
    )
  })
})

test(`a sidebar add whose subtask fails says its new main task was added and keeps the draft`, async () => {
  await withApp(async (server) => {
    server.calendarList = [{ href: LIST_HREF, displayName: `Daily`, changeMarker: `c1` }]
    await refresh()
    const handle = server.handle.bind(server)
    let creates = 0
    server.handle = (request) =>
      request.method === `POST` && ++creates === 2
        ? Promise.resolve(error(500, `failed`, `No room`))
        : handle(request)
    toasts.clear()
    await mount(
      <SidebarView compact currentPath="/lists/daily" navigate={() => {}} />,
      async ({ root, window }) => {
        const field = must<HTMLTextAreaElement>(root, `[data-e2e="new-task-title"]`)
        await act(() => {
          field.focus()
          field.value = `Milk / Groceries`
          field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as never)
        })
        await act(async () => {
          field.dispatchEvent(
            new window.KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }) as never,
          )
        })
        await act(() => {
          field.dispatchEvent(
            new window.KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }) as never,
          )
        })
        await until(() => toasts.list.value.length > 0)
        expect(toasts.list.value.map((toast) => toast.body)).toEqual([
          `The main task “Groceries” was added, but “Milk” was not: The request failed (500).`,
        ])
        expect(field.value).toBe(`Milk / Groceries`)
      },
    )
  })
})

/**
 * Types `line` into the sidebar's field on the screen at `path` and presses Enter. Answers with the
 * destination shown under the form, the stored task's text and the toasts raised.
 */
async function addFromSidebar(path: string, line: string) {
  let result = { hint: ``, ics: ``, toasts: [] as string[] }
  await withApp(async (server) => {
    server.calendarList = [{ href: LIST_HREF, displayName: `Daily`, changeMarker: `c1` }]
    await refresh()
    toasts.clear()
    await mount(
      <SidebarView compact currentPath={path} navigate={() => {}} />,
      async ({ root, window }) => {
        const field = must<HTMLTextAreaElement>(root, `[data-e2e="new-task-title"]`)
        const hint = must(root, `[data-e2e="new-task-destination"]`).textContent ?? ``
        await act(() => {
          field.value = line
          field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as never)
        })
        await act(() => {
          field.dispatchEvent(
            new window.KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }) as never,
          )
        })
        // The field empties once the add has ended, and any toast is raised before that.
        await until(() => field.value === ``)
        result = {
          hint,
          ics: [...server.objects.values()].map((o) => o.ics).join(``),
          toasts: toasts.list.value.map((toast) => String(toast.body)),
        }
      },
    )
  })
  return result
}

const todayStamp = () => isoDateInTz(new Date(), browserZone()).replaceAll(`-`, ``)

test(`a task with no date added from the sidebar on Today is due today`, async () => {
  const added = await addFromSidebar(`/`, `Milk`)
  expect(added.hint).toBe(`Added to your default list, due today`)
  expect(added.ics).toContain(`DUE;VALUE=DATE:${todayStamp()}`)
  expect(added.toasts).toEqual([])
})

test(`a task added from the sidebar that Today does not show is announced`, async () => {
  const added = await addFromSidebar(`/`, `Milk in 3 days`)
  expect(added.ics).toContain(`SUMMARY:Milk`)
  expect(added.toasts).toEqual([`Added to Daily`])
})

test(`outside Today the sidebar names the list, and says where an unseen task went`, async () => {
  const added = await addFromSidebar(`/upcoming`, `Milk`)
  expect(added.hint).toBe(`Added to Daily`)
  expect(added.ics).not.toContain(`DUE`)
  expect(added.toasts).toEqual([`Added to Daily`])
})

test(`a task the screen on show will list raises no toast`, async () => {
  expect((await addFromSidebar(`/upcoming`, `Milk tomorrow`)).toasts).toEqual([])
  expect((await addFromSidebar(`/lists/errands`, `Milk`)).toasts).toEqual([])
})
