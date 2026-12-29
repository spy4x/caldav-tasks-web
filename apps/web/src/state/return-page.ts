/** The pages the task editor and Search go back to, kept in memory while the owner is signed in. */
import { PATHS } from "@ui/frame.tsx"
import { internalTarget } from "../routes.ts"

let beforeTask: string | null = null
let beforeSearch: string | null = null

/** Notes the page on screen, with its query: that is where the filters are. */
export function rememberPage(address: string): void {
  const path = internalTarget(address)
  if (path === null) return
  if (!path.startsWith(`/tasks/`)) beforeTask = path
  if (!path.startsWith(PATHS.search)) beforeSearch = path
}

/** Where Save, Delete and Back in the editor return; none on a direct visit. */
export const pageBeforeTask = (): string | null => beforeTask

/** Where Search's Back arrow and Escape return. Today at first. */
export const pageBeforeSearch = (): string => beforeSearch ?? PATHS.today

/** For sign-out: the next person on this device starts with no page to return to. */
export function forgetPages(): void {
  beforeTask = beforeSearch = null
}
