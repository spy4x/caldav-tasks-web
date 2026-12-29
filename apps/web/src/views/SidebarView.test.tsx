/// <reference lib="deno.ns" />
import "fake-indexeddb/auto"
import { expect } from "@std/expect"
import { act } from "preact/test-utils"
import { LIST_HREF } from "@tasks/fixtures/tasksorg.ts"
import { mount, must } from "@ui/mount.test.tsx"
import { refresh } from "../state/sync.ts"
import { error, withApp } from "../state/testing.ts"
import { toasts } from "../state/toasts.ts"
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

Deno.test(`one Enter on a suggested main task adds the new task under it`, async () => {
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
        await new Promise((resolve) => setTimeout(resolve, 200))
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

Deno.test(`a sidebar add whose subtask fails says its new main task was added and keeps the draft`, async () => {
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
        await act(async () => {
          field.dispatchEvent(
            new window.KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }) as never,
          )
          await new Promise((resolve) => setTimeout(resolve, 200))
        })
        expect(toasts.list.value.map((toast) => toast.body)).toEqual([
          `The main task “Groceries” was added, but “Milk” was not: The request failed (500).`,
        ])
        expect(field.value).toBe(`Milk / Groceries`)
      },
    )
  })
})
