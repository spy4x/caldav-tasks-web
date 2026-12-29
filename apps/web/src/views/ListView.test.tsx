/// <reference lib="deno.ns" />
import "fake-indexeddb/auto"
import { expect } from "@std/expect"
import { memoryLocation } from "wouter-preact/memory-location"
import { Route, Router } from "wouter-preact"
import { onPage } from "./on-page.test.tsx"
import { withApp } from "../state/testing.ts"
import { refresh } from "../state/sync.ts"
import { LIST_HREF } from "@tasks/fixtures/tasksorg.ts"
import { ROUTES } from "../routes.ts"
import { ListView } from "./ListView.tsx"

Deno.test(`a list page says it is loading while the lists are not known yet`, async () => {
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

Deno.test(`a list shows every finished task until a shorter period is chosen`, async () => {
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
        await new Promise((resolve) => setTimeout(resolve, 100))
        const range = root.querySelector<HTMLSelectElement>(`[data-e2e="completed-range"]`)
        expect(range?.value).toBe(`all`)
        expect(root.querySelector(`[data-e2e="completed-section"]`)?.textContent).toContain(
          `Long ago`,
        )
      },
    )
  })
})
