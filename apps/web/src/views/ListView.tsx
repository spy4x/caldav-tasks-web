import { useNow } from "@spy4x/preact-signals/now"
import { useSignal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useLocation, useParams, useSearch } from "wouter-preact"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { CompletedRange, ListScreen } from "@ui/list-screen.tsx"
import { LoadingBody } from "@ui/task-screen.tsx"
import { DeleteTaskDialog } from "@ui/task-editor-screen.tsx"
import type { Task } from "@spy4x/time/ical-tasks-model"
import { calendarsLoaded } from "../state/calendars.ts"
import { loadCompleted } from "../state/sync.ts"
import { subtasksOf } from "../state/task-writes.ts"
import { taskLists } from "../state/task-lists.ts"
import { tasks } from "../state/tasks.ts"
import { findListBySlug, listSettingsPath, taskPath } from "../routes.ts"
import { browserZone } from "./clock.ts"
import { sortFromParam, sortToParam, tagsFromParam, tagsToParam } from "./list-filters.ts"
import { NotFoundView } from "./NotFoundView.tsx"
import {
  addSiblingTask,
  completeWithUndo,
  deleteWithUndo,
  focusUndo,
  loadHiddenSubtasks,
  moveUnder,
  renameTask,
  reorderInList,
} from "./task-actions.ts"
import { useQuickAdd } from "./use-quick-add.ts"

/**
 * A list, wired. The sort and the tag filter live in the address (`?sort=due&tags=home`), so a
 * reload, a bookmark and the Back button keep them.
 */
export function ListView() {
  const { slug = `` } = useParams<{ slug: string }>()
  const [, navigate] = useLocation()
  const list = findListBySlug(taskLists.value, slug)
  const params = new URLSearchParams(useSearch())
  const sort = useSignal(params.get(`sort`) ?? ``)
  const tags = useSignal(params.get(`tags`) ?? ``)
  const doneParam = useSignal(params.get(`done`) ?? ``)
  useUrlFilters({
    sort: { signal: sort, urlParam: `sort`, initialValue: `` },
    tags: { signal: tags, urlParam: `tags`, initialValue: `` },
    done: { signal: doneParam, urlParam: `done`, initialValue: `` },
  })
  const completedRange = Object.values(CompletedRange).includes(doneParam.value as CompletedRange)
    ? doneParam.value as CompletedRange
    : CompletedRange.All
  const quickAdd = useQuickAdd({ listHref: list?.href })
  const listHref = list?.href
  const now = useNow({ zone: browserZone() }).value
  useEffect(() => {
    if (listHref) void loadCompleted(listHref)
  }, [listHref])

  const asking = useSignal<{ task: Task; subtasks: number; byKeyboard: boolean } | null>(null)
  /** Deletes, and after a key press puts focus on Undo: the pressed button is gone with its row. */
  async function remove(task: Task, byKeyboard: boolean) {
    await deleteWithUndo(task)
    if (byKeyboard) focusUndo()
  }
  /** A task with no subtasks goes at once; one with them asks first, so none go unseen. */
  async function askToDelete(task: Task) {
    const byKeyboard = document.activeElement?.matches(`:focus-visible`) === true
    await loadHiddenSubtasks(task)
    const subtasks = subtasksOf(task, tasks.value).length
    if (subtasks === 0) await remove(task, byKeyboard)
    else asking.value = { task, subtasks, byKeyboard }
  }

  if (!list) return calendarsLoaded.value ? <NotFoundView /> : <LoadingBody label="Loading list" />
  return (
    <>
      <ListScreen
        list={list}
        tasks={tasks.value.filter((task) => task.listHref === list.href)}
        zone={browserZone()}
        now={now}
        loading={!calendarsLoaded.value}
        sort={sortFromParam(sort.value)}
        onSortChange={(mode) => sort.value = sortToParam(mode)}
        activeTags={tagsFromParam(tags.value)}
        onActiveTagsChange={(next) => tags.value = tagsToParam(next)}
        completedRange={completedRange}
        onCompletedRangeChange={(range) =>
          doneParam.value = range === CompletedRange.All ? `` : range}
        onComplete={(task, done) => void completeWithUndo(task, done)}
        onOpen={(task) => navigate(taskPath(task))}
        onRenameTask={(task, title) => void renameTask(task, title)}
        onAddSibling={(task, title) => void addSiblingTask(task, title)}
        onDeleteTask={(task) => void askToDelete(task)}
        onMoveTask={(task, parent, siblings, to) =>
          void moveUnder(list.href, task, parent, siblings, to, browserZone())}
        onReorder={(task, siblings, to) =>
          void reorderInList(list.href, task, siblings, to, browserZone())}
        onQuickAdd={(parsed) => void quickAdd.add(parsed)}
        quickAddBusy={quickAdd.busy.value}
        navigate={navigate}
        // Name, colour and delete share one settings page; Delete lives in its "More actions".
        onRename={() => navigate(listSettingsPath(list))}
        onChangeColor={() => navigate(listSettingsPath(list))}
      />
      {asking.value && (
        <DeleteTaskDialog
          title={asking.value.task.title}
          subtasks={asking.value.subtasks}
          onConfirm={() => {
            const { task, byKeyboard } = asking.value!
            asking.value = null
            void remove(task, byKeyboard)
          }}
          onCancel={() => asking.value = null}
        />
      )}
    </>
  )
}
