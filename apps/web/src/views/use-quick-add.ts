import { useSignal } from "@preact/signals"
import { QuickAddPriority, type QuickAddResult } from "@spy4x/platform"
import { IcalDateKind } from "@spy4x/time/ical"
import type { NewTaskFields } from "@spy4x/time/ical-tasks-edit"
import { isOpen, type Task, type TaskDate } from "@spy4x/time/ical-tasks-model"
import { splitParent } from "@ui/sidebar.tsx"
import { floatingDue } from "@ui/due-label.ts"
import { calendarsLoaded } from "../state/calendars.ts"
import { taskLists } from "../state/task-lists.ts"
import { addTask } from "../state/task-writes.ts"
import { toasts } from "../state/toasts.ts"
import { tasks, WriteKind } from "../state/tasks.ts"
import { isoDateInTz } from "@spy4x/time/tz"
import { browserZone } from "./clock.ts"

/** Where a quick-added task goes: the named list, else the first one, or why there is none. */
export function quickAddTarget(
  lists: readonly { href: string }[],
  loaded: boolean,
  named?: string,
): { listHref: string } | { error: string } {
  const listHref = named ?? lists[0]?.href
  if (listHref) return { listHref }
  return {
    error: loaded
      ? `There is no list to add the task to yet.`
      : `Your lists are still loading. Try again in a moment.`,
  }
}

/** The iCalendar `PRIORITY` of each quick-add word, as Tasks.org writes it. */
const PRIORITY: Record<QuickAddPriority, number> = {
  [QuickAddPriority.High]: 1,
  [QuickAddPriority.Medium]: 5,
  [QuickAddPriority.Low]: 9,
}

/**
 * The task a parsed line stands for. A typed date wins; with none, `dueToday` dates it today. A
 * typed time is a floating wall clock, as the task editor writes a new time. A `@context`
 * is kept as a tag, so no typed word is lost.
 */
export function newTaskFromQuickAdd(
  parsed: QuickAddResult,
  options: { dueToday?: boolean; now: Date; zone: string },
): NewTaskFields {
  const { due, tags, contexts, priority } = parsed
  let taskDue: TaskDate | undefined
  if (due?.time !== undefined) taskDue = floatingDue(due.date, due.time)
  else if (due) taskDue = { kind: IcalDateKind.Date, date: due.date }
  else if (options.dueToday) {
    taskDue = { kind: IcalDateKind.Date, date: isoDateInTz(options.now, options.zone) }
  }
  const allTags = [...tags, ...contexts]
  return {
    title: parsed.title,
    ...(allTags.length ? { tags: allTags } : {}),
    ...(taskDue ? { due: taskDue } : {}),
    ...(priority !== undefined ? { priority: PRIORITY[priority] } : {}),
  }
}

/**
 * The open top-level task of `listHref` called `title` (case and spaces aside), created first when
 * there is none; `made` says it was created by this call.
 */
async function namedParent(
  listHref: string,
  title: string,
): Promise<{ parent?: Task; made?: boolean } | { error: string }> {
  const name = title.trim().toLowerCase()
  const parent = tasks.value.find((task) =>
    task.listHref === listHref && isOpen(task) && !task.parentUid &&
    task.title.trim().toLowerCase() === name
  )
  if (parent) return { parent }
  const made = await addTask({ title: title.trim() }, { listHref })
  if (made.kind === WriteKind.Failed) return { error: made.message }
  return made.kind === WriteKind.Saved ? { parent: made.task, made: true } : {}
}

/** What to say when the subtask failed after `parent` was made for it, so nobody adds it twice. */
const onlyParentAdded = (parent: string, title: string, reason: string): string =>
  `The main task “${parent}” was added, but “${title}” was not: ${reason}`

/**
 * Adds `fields` to `listHref`, under `under.parent`, or else under the main task called
 * `under.title` (made when missing), and shows why when it could not. Answers with the saved task.
 */
export async function createQuickTask(
  listHref: string,
  fields: NewTaskFields,
  under: { parent?: Task; title?: string } = {},
): Promise<Task | undefined> {
  let parent = under.parent
  let made: Task | undefined
  if (!parent && under.title) {
    const found = await namedParent(listHref, under.title)
    if (`error` in found) {
      toasts.error({ title: ``, body: found.error })
      return
    }
    parent = found.parent
    if (found.made) made = found.parent
  }
  const result = await addTask(fields, { listHref, parent })
  if (result.kind === WriteKind.Saved) return result.task
  if (result.kind === WriteKind.Failed) {
    const body = made ? onlyParentAdded(made.title, fields.title, result.message) : result.message
    toasts.error({ title: ``, body })
  }
}

/**
 * The quick add form's wiring: `add(parsed)` creates a task in `listHref` (the first list when none
 * is named) from a parsed line, nested under the main task named after ` / ` (made when missing),
 * due today when `dueToday` and the line names no date, and shows
 * why when it could not. `busy` is true while a request runs.
 */
export function useQuickAdd(options: { listHref?: string; dueToday?: boolean } = {}) {
  const busy = useSignal(false)
  async function add(parsed: QuickAddResult): Promise<void> {
    const target = quickAddTarget(taskLists.value, calendarsLoaded.value, options.listHref)
    if (`error` in target) {
      toasts.error({ title: ``, body: target.error })
      return
    }
    const { listHref } = target
    const split = splitParent(parsed.title)
    const fields = newTaskFromQuickAdd({ ...parsed, title: split.child }, {
      dueToday: options.dueToday,
      now: new Date(),
      zone: browserZone(),
    })
    busy.value = true
    try {
      await createQuickTask(listHref, fields, { title: split.parent })
    } finally {
      busy.value = false
    }
  }
  return { busy, add }
}
