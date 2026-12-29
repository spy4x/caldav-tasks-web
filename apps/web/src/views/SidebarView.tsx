import { useSignal } from "@preact/signals"
import { parseQuickAdd } from "@spy4x/platform"
import { IcalDateKind } from "@spy4x/time/ical"
import { isOpen, type Task } from "@spy4x/time/ical-tasks-model"
import { todayView, upcomingView } from "@spy4x/platform/universal/ical-tasks-view"
import { PATHS } from "@ui/frame.tsx"
import { todayAddHint } from "@ui/today-screen.tsx"
import { type NewTaskInput, Sidebar, type SidebarLink } from "@ui/sidebar.tsx"
import { findListBySlug, listPath, ROUTES } from "../routes.ts"
import { taskLists } from "../state/task-lists.ts"
import { calendarsLoaded } from "../state/calendars.ts"
import { tasks } from "../state/tasks.ts"
import { toasts } from "../state/toasts.ts"
import { browserZone } from "./clock.ts"
import { createQuickTask, newTaskFromQuickAdd, quickAddTarget } from "./use-quick-add.ts"

/**
 * The sidebar, wired: a new task goes into the list on screen, or the first list anywhere
 * else; on Today it is due today unless dated, and a toast says where it went when the screen
 * does not list it. Its text is read like the quick add's (a date, `!high`, `#tag`), and it can be nested
 * under one of that list's open top-level tasks, which is created first when named but missing.
 */
export function SidebarView(
  { currentPath, navigate, compact }: {
    currentPath: string
    navigate: (path: string) => void
    compact?: boolean
  },
) {
  const busy = useSignal(false)
  const lists = taskLists.value
  const slug = /^\/lists\/([^/]+)$/.exec(currentPath)?.[1]
  let onScreen = undefined
  if (slug) {
    try {
      onScreen = findListBySlug(lists, decodeURIComponent(slug))
    } catch {
      onScreen = undefined
    }
  }
  const target = onScreen ?? lists[0]
  const parents = target
    ? tasks.value.filter((t) => t.listHref === target.href && isOpen(t) && !t.parentUid)
    : []
  const zone = browserZone()
  const { overdue, today } = todayView(tasks.value, new Date(), zone)

  const links: SidebarLink[] = [
    { label: `Today`, href: PATHS.today, count: overdue.length + today.length },
    { label: `Upcoming`, href: PATHS.upcoming },
    ...lists.map((list) => ({
      label: list.name,
      href: listPath(list),
      color: list.color,
      count: list.openCount,
    })),
  ]

  const onToday = currentPath === PATHS.today

  /** Whether the screen lists `task`, which is in the sidebar's target list. */
  const onShow = (task: Task, now: Date) => {
    if (onScreen) return true
    if (currentPath === PATHS.upcoming) return upcomingView([task], now, zone).length > 0
    const view = todayView([task], now, zone)
    return onToday && view.overdue.length + view.today.length > 0
  }

  async function add(input: NewTaskInput): Promise<boolean> {
    const to = quickAddTarget(lists, calendarsLoaded.value, target?.href)
    if (`error` in to) {
      toasts.error({ title: ``, body: to.error })
      return false
    }
    const now = new Date()
    const read = newTaskFromQuickAdd(parseQuickAdd(input.text, { now, timeZone: zone }), {
      dueToday: onToday,
      now,
      zone,
    })
    const fields = {
      ...read,
      // Text that was only a date ("Friday") keeps its words as the title.
      title: read.title || input.text,
      ...(input.due ? { due: { kind: IcalDateKind.Date, date: input.due } } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
    }
    busy.value = true
    try {
      const made = await createQuickTask(to.listHref, fields, {
        parent: parents.find((p) => p.uid === input.parentUid),
        title: input.parentTitle,
      })
      if (made && !onShow(made, now)) {
        toasts.success({ title: ``, body: `Added to ${target!.name}` })
      }
      return made !== undefined
    } finally {
      busy.value = false
    }
  }

  return (
    <Sidebar
      currentPath={currentPath}
      links={links}
      newListHref={ROUTES.newList}
      settingsHref={PATHS.more}
      parents={parents}
      zone={zone}
      busy={busy.value}
      destination={target &&
        ((hasDue) => onToday ? todayAddHint(hasDue) : `Added to ${target.name}`)}
      onAdd={add}
      navigate={navigate}
      compact={compact}
    />
  )
}
