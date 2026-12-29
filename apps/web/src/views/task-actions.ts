import type { Task } from "@spy4x/time/ical-tasks-model"
import { toasts } from "../state/toasts.ts"
import { savedTasks, shownAhead } from "../state/task-store.ts"
import { addTask, deleteTaskTree, restoreTask } from "../state/task-writes.ts"
import { type ReorderWrite, reorderWrites } from "@tasks/reorder.ts"
import { findCalendar } from "../state/calendars.ts"
import { loadCompleted } from "../state/sync.ts"
import {
  keepMineAfterConflict,
  MOVED_ELSEWHERE,
  saveTask,
  setTaskDone,
  setTaskParent,
  type TaskConflict,
  tasks,
  undoWrite,
  WriteKind,
  type WriteResult,
} from "../state/tasks.ts"

const NO_HEADING = ``
const DELETE_UNDO = `delete-undo`

/** Puts focus on the newest delete's Undo, once it is drawn. The toast waits while it has focus. */
export function focusUndo(): void {
  setTimeout(() => {
    const buttons = document.querySelectorAll<HTMLElement>(`[data-e2e="${DELETE_UNDO}"]`)
    buttons[buttons.length - 1]?.focus()
  }, 50)
}

/** Shows why a write did not go through. Resolves `true` when it was saved. */
function reportFailure(result: WriteResult): boolean {
  switch (result.kind) {
    case WriteKind.Saved:
      return true
    case WriteKind.Conflict:
      toasts.error({
        title: NO_HEADING,
        body: `The task changed elsewhere. Open it and try again.`,
      })
      return false
    case WriteKind.Failed:
      toasts.error({ title: NO_HEADING, body: result.message })
      return false
  }
}

/** Runs an undo and says how it went. */
async function undo(run: () => Promise<WriteResult>, done: string): Promise<void> {
  if (reportFailure(await run())) toasts.success({ title: NO_HEADING, body: done })
}

/**
 * Completes or reopens a task and offers Undo in a toast. Undo writes the text from before over
 * the saved copy, and says so when the task changed elsewhere in between instead of overwriting it.
 */
export async function completeWithUndo(task: Task, done: boolean): Promise<void> {
  const result = await setTaskDone(task, done)
  if (!reportFailure(result) || result.kind !== WriteKind.Saved) return
  const saved = result.task
  toasts.success({
    title: NO_HEADING,
    body: done ? `Completed "${task.title}"` : `Reopened "${task.title}"`,
    action: {
      label: `Undo`,
      onAction: () => undo(() => undoWrite(saved, task.ics), `Undone`),
    },
  })
}

/**
 * Loads the completed tasks of the list `task` is in, unless the device has them. A completed
 * subtask is a subtask: the delete question counts it and the delete takes it, so both need it in
 * the cache. Offline it stays unknown.
 */
export async function loadHiddenSubtasks(task: Task): Promise<void> {
  if (findCalendar(task.listHref)?.completedLoaded === false) await loadCompleted(task.listHref)
}

/**
 * Puts deleted tasks back one after another, a task before its subtasks. One that cannot be put
 * back does not stop the rest, and the toast names it.
 */
async function restoreAll(deleted: readonly Task[]): Promise<void> {
  const lost: string[] = []
  let reason = ``
  for (const task of deleted) {
    const result = await restoreTask(task)
    if (result.kind === WriteKind.Saved) continue
    lost.push(`"${task.title}"`)
    reason = result.kind === WriteKind.Failed ? result.message : `The task changed elsewhere.`
  }
  if (lost.length === 0) return void toasts.success({ title: NO_HEADING, body: `Restored` })
  toasts.error({
    title: NO_HEADING,
    body: `Restored ${deleted.length - lost.length} of ${deleted.length} tasks. ` +
      `Could not restore ${lost.join(`, `)}: ${reason}`,
    duration: 0,
  })
}

/**
 * Deletes a task with every subtask under it and offers Undo in a toast. Undo creates them again
 * from the text they had. Resolves `true` when the task itself is gone, so the caller can leave its
 * page; a subtask the server refused to delete is named in a second toast.
 */
export async function deleteWithUndo(task: Task): Promise<boolean> {
  await loadHiddenSubtasks(task)
  const { result, deleted } = await deleteTaskTree(task)
  const whole = reportFailure(result)
  if (deleted.length === 0) return false
  const gone = deleted[0].uid === task.uid
  const under = deleted.length - 1
  toasts.success({
    title: NO_HEADING,
    body: !gone
      ? `Deleted ${deleted.length} of the subtasks of "${task.title}"`
      : under === 0
      ? `Deleted "${task.title}"`
      : `Deleted "${task.title}" and its ${under === 1 ? `subtask` : `${under} subtasks`}`,
    action: {
      label: `Undo`,
      onAction: () => restoreAll(deleted),
      dataE2E: DELETE_UNDO,
    },
  })
  return whole || gone
}

/** Why a write of a new position failed. */
function reorderFailure(result: Exclude<WriteResult, { kind: WriteKind.Saved }>): string {
  return result.kind === WriteKind.Conflict
    ? `a task changed elsewhere. Check the list and drag again.`
    : result.message
}

/** The toast for a failed write during a drag: the order may be half changed, so say so. */
function reportReorderFailure(result: WriteResult): boolean {
  if (result.kind === WriteKind.Saved) return true
  toasts.error({
    title: NO_HEADING,
    body: `Could not save the new order: ${reorderFailure(result)}`,
  })
  return false
}

/** Shows `changes` at once while `write` runs; the saved copies take over when it ends. */
async function showingAhead<T>(
  changes: ReadonlyMap<string, Partial<Task>>,
  write: () => Promise<T>,
): Promise<T> {
  shownAhead.value = new Map([...shownAhead.value, ...changes])
  try {
    return await write()
  } finally {
    const rest = new Map(shownAhead.value)
    for (const uid of changes.keys()) rest.delete(uid)
    shownAhead.value = rest
  }
}

/** The new positions of `writes`, as changes to show ahead. */
function positions(writes: ReorderWrite[], into = new Map<string, Partial<Task>>()) {
  for (const { task, edit } of writes) {
    into.set(task.uid, { ...into.get(task.uid), sortOrder: edit.sortOrder ?? undefined })
  }
  return into
}

const listTasks = (listHref: string) => savedTasks().filter((each) => each.listHref === listHref)

/**
 * Moves a task to `toIndex` among the `visible` siblings in manual order, in the list `listHref`.
 * The new order shows at once. Every loaded task of the list counts, so hidden siblings keep their
 * place; before the first drag in a list, its completed tasks are loaded too, as "Show completed"
 * loads them. Writes the fewest tasks that keep the order (the moved one, a neighbour, or a few
 * spread out), one after another. Failures show a toast; a failure after the first write leaves
 * the earlier ones saved. Resolves `true` when every write was saved.
 */
export async function reorderInList(
  listHref: string,
  task: Task,
  visible: readonly Task[],
  toIndex: number,
  zone: string,
): Promise<boolean> {
  const writes = (all: readonly Task[]) => reorderWrites(all, visible, task.uid, toIndex, zone)
  return await showingAhead(positions(writes(listTasks(listHref))), async () => {
    if (findCalendar(listHref)?.completedLoaded === false) await loadCompleted(listHref)
    for (const write of writes(listTasks(listHref))) {
      if (!reportReorderFailure(await saveTask(write.task, write.edit))) return false
    }
    return true
  })
}

/** Whether `parent` is `task` or sits under it, at any depth: nesting there would make a loop. */
export function isWithin(parent: Task, task: Task, all: readonly Task[]): boolean {
  const byUid = new Map(all.map((each) => [each.uid, each]))
  const seen = new Set<string>()
  for (
    let at: Task | undefined = parent;
    at && !seen.has(at.uid);
    at = byUid.get(at.parentUid ?? ``)
  ) {
    if (at.uid === task.uid) return true
    seen.add(at.uid)
  }
  return false
}

/**
 * Moves `task` under `parent` (the top level when `undefined`), at `toIndex` among `siblings`, its
 * new siblings in the order shown. Shows the move at once, then writes the new parent and the
 * position. Refused under one of its own subtasks or in another list. Offers Undo, which puts it
 * back under its old parent and in its old place.
 */
export async function moveUnder(
  listHref: string,
  task: Task,
  parent: Task | undefined,
  siblings: readonly Task[],
  toIndex: number,
  zone: string,
): Promise<void> {
  if (task.listHref !== listHref || (parent && parent.listHref !== listHref)) return
  // A completed task the device has not loaded could hide that `parent` sits under `task`.
  await loadHiddenSubtasks(task)
  if (parent && isWithin(parent, task, listTasks(listHref))) {
    if (parent.uid !== task.uid) {
      toasts.error({ title: NO_HEADING, body: `A task can't go under one of its own subtasks.` })
    }
    return
  }
  const before = task.parentUid
  const moved = (all: readonly Task[]) =>
    all.map((each) => each.uid === task.uid ? { ...each, parentUid: parent?.uid } : each)
  const visible = [...siblings.slice(0, toIndex), task, ...siblings.slice(toIndex)]
  const order = reorderWrites(moved(listTasks(listHref)), visible, task.uid, toIndex, zone)
  const ahead = positions(order, new Map([[task.uid, { parentUid: parent?.uid }]]))
  const written: ReorderWrite[] = []
  let unordered: string | undefined
  const saved = await showingAhead(ahead, async () => {
    const result = await setTaskParent(task, parent?.uid)
    if (!reportFailure(result) || result.kind !== WriteKind.Saved) return false
    for (const write of order) {
      const base = write.task.uid === task.uid ? result.task : write.task
      const wrote = await saveTask(base, write.edit)
      if (wrote.kind !== WriteKind.Saved) {
        unordered = reorderFailure(wrote)
        break
      }
      written.push(write)
    }
    return true
  })
  if (!saved) return
  const done = parent
    ? `Moved "${task.title}" under "${parent.title}"`
    : `Moved "${task.title}" out to the top level`
  toasts[unordered ? `warning` : `success`]({
    title: NO_HEADING,
    body: unordered ? `${done}, but the new order was not saved: ${unordered}` : done,
    action: { label: `Undo`, onAction: () => undoMove(task, parent, before, written) },
  })
}

/**
 * Puts a moved task back under `before` and restores the positions the move wrote. Refused when
 * the task has moved again since, or when the old parent now sits under it.
 */
async function undoMove(
  task: Task,
  parent: Task | undefined,
  before: string | undefined,
  written: readonly ReorderWrite[],
): Promise<void> {
  const current = (uid: string) => listTasks(task.listHref).find((each) => each.uid === uid)
  const refuse = (body: string) => void toasts.error({ title: NO_HEADING, body })
  const now = current(task.uid)
  if (!now) return refuse(`"${task.title}" is no longer in this list.`)
  if (now.parentUid !== parent?.uid) return refuse(MOVED_ELSEWHERE)
  const old = before ? current(before) : undefined
  if (old && isWithin(old, now, listTasks(task.listHref))) {
    return refuse(`Could not move back: "${old.title}" is now one of its subtasks.`)
  }
  const result = await setTaskParent(now, before)
  if (!reportFailure(result)) return
  for (const { task: was, edit } of written) {
    const each = current(was.uid)
    // A position changed again since the move stays as it is.
    if (!each || each.sortOrder !== (edit.sortOrder ?? undefined)) continue
    if (!reportReorderFailure(await saveTask(each, { sortOrder: was.sortOrder ?? null }))) return
  }
  toasts.success({ title: NO_HEADING, body: `Moved back` })
}

/** Saves a title typed into a row, and says why when it could not be saved. */
export async function renameTask(task: Task, title: string): Promise<void> {
  const result = await saveTask(task, { title })
  if (result.kind === WriteKind.Failed) toasts.error({ title: ``, body: result.message })
  else if (result.kind === WriteKind.Conflict) offerTypedTitle(result.conflict, title)
}

/**
 * A rename that met another device's title: theirs shows, and the toast holds what was typed
 * until the person saves it over theirs or dismisses the toast.
 */
function offerTypedTitle(conflict: TaskConflict, title: string): void {
  toasts.warning({
    title: NO_HEADING,
    body: `This task was renamed "${conflict.theirs.title}" elsewhere. ` +
      `Your title "${title}" is not saved.`,
    duration: 0,
    action: {
      label: `Keep my title`,
      onAction: async () => {
        const result = await keepMineAfterConflict(conflict)
        if (result.kind === WriteKind.Saved) return
        toasts.error({
          title: NO_HEADING,
          body: `Could not save your title "${title}". Try renaming again.`,
          duration: 0,
        })
      },
    },
  })
}

/** Adds a task beside `task`: in its list, under its parent when it is a subtask. */
export async function addSiblingTask(task: Task, title: string): Promise<void> {
  const parent = task.parentUid
    ? tasks.value.find((candidate) => candidate.uid === task.parentUid)
    : undefined
  const result = await addTask({ title }, { listHref: task.listHref, parent })
  if (result.kind === WriteKind.Failed) toasts.error({ title: ``, body: result.message })
}
