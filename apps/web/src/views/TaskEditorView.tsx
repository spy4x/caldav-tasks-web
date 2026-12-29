import { useSignal } from "@preact/signals"
import { useEffect, useRef } from "preact/hooks"
import { Redirect, useLocation, useRouter } from "wouter-preact"
import { LoadingBody } from "@ui/task-screen.tsx"
import { type TaskDraft, type TaskEditorErrors, TaskEditorScreen } from "@ui/task-editor-screen.tsx"
import { leaveGuard } from "../leave-guard.ts"
import { calendarsLoaded } from "../state/calendars.ts"
import { SessionStatus, sessionStatus } from "../state/session.ts"
import { allTags, taskLists } from "../state/task-lists.ts"
import {
  keepMineAfterConflict,
  saveTask,
  type TaskConflict,
  tasks,
  waitsForChoice,
  WriteKind,
} from "../state/tasks.ts"
import type { WriteResult } from "../state/tasks.ts"
import { addTask, subtasksOf } from "../state/task-writes.ts"
import { toasts } from "../state/toasts.ts"
import { listPath, taskPath, taskUid } from "../routes.ts"
import { browserZone } from "./clock.ts"
import { NotFoundView } from "./NotFoundView.tsx"
import { deleteWithUndo, loadHiddenSubtasks } from "./task-actions.ts"
import { draftToEdit } from "./task-edit.ts"

/** The page open before the editor, where Save, Delete and Back return; none on a direct visit. */
let pageBefore: string | null = null

/** Notes the page on screen, unless it is a task's editor. */
export function rememberPageBeforeTask(path: string): void {
  if (!path.startsWith(`/tasks/`)) pageBefore = path
}

const SAVED_BEHIND_CONFLICT =
  `Saved on this device only. This task waits for your choice at the top of the page.`

/**
 * The task editor, wired. A save that meets an edit made elsewhere opens the conflict dialog;
 * "Keep mine" writes the form as it stands then, not the one that collided.
 */
export function TaskEditorView() {
  // The router's own hook gives the address as the browser holds it; `useParams` gives it half
  // decoded, which loses a UID with `@`, `/`, `?`, `#` or `+` in it.
  const router = useRouter()
  const uid = taskUid(router.hook(router)[0])
  const [, navigate] = useLocation()
  const saving = useSignal(false)
  // While a delete runs: the list to go back to. A queued delete hides the task at once, long
  // before the server has answered, so the editor leaves then instead of showing "Not found".
  const deletingFrom = useSignal<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => () => void (mounted.current = false), [])
  const errors = useSignal<TaskEditorErrors>({})
  const conflict = useSignal<TaskConflict | null>(null)
  // "Sign in again" worked: the message the ended session left under the form no longer holds.
  const session = sessionStatus.value
  const lastSession = useRef(session)
  useEffect(() => {
    if (lastSession.current === SessionStatus.Expired && session === SessionStatus.SignedIn) {
      errors.value = { ...errors.value, form: undefined }
    }
    lastSession.current = session
  }, [session])
  const task = tasks.value.find((candidate) => candidate.uid === uid)
  if (!task) {
    if (deletingFrom.value !== null) return <Redirect to={deletingFrom.value} />
    return calendarsLoaded.value ? <NotFoundView /> : <LoadingBody label="Loading task" />
  }
  const backHref = pageBefore ?? listPath(task.listHref)

  /** Shows the outcome of a save; resolves `true` when it went through. */
  function settle(result: WriteResult): boolean {
    switch (result.kind) {
      case WriteKind.Saved:
        conflict.value = null
        errors.value = {}
        return true
      case WriteKind.Conflict:
        conflict.value = result.conflict
        return false
      case WriteKind.Failed:
        errors.value = { form: result.message }
        return false
    }
  }

  async function run(write: () => Promise<WriteResult>): Promise<void> {
    saving.value = true
    errors.value = {}
    try {
      const result = await write()
      if (settle(result)) {
        if (waitsForChoice(result)) toasts.warning({ title: ``, body: SAVED_BEHIND_CONFLICT })
        else toasts.success({ title: ``, body: `Saved` })
        navigate(backHref)
      }
    } finally {
      saving.value = false
    }
  }

  return (
    <TaskEditorScreen
      task={task}
      lists={taskLists.value}
      tagSuggestions={allTags.value}
      subtasks={tasks.value.filter((candidate) =>
        candidate.parentUid === task.uid && candidate.listHref === task.listHref
      )}
      subtaskHref={taskPath}
      subtaskCount={subtasksOf(task, tasks.value).length}
      onDeleteAsked={() => void loadHiddenSubtasks(task)}
      // `base` is the version the form started from: saving against it lets a change made
      // elsewhere since then be merged, or reported as a conflict.
      onSave={(draft, base) => void run(() => saveTask(base, draftToEdit(base, draft)))}
      saving={saving.value}
      errors={errors.value}
      conflict={conflict.value !== null}
      onKeepMine={(draft: TaskDraft) => {
        const collided = conflict.value
        if (!collided) return
        // The form may have changed since the collision, so the edit is made again from it.
        const edit = draftToEdit(collided.base, draft)
        void run(() => keepMineAfterConflict({ ...collided, edit }))
      }}
      // The cache already holds their copy and the screen has restarted the form from it.
      onUseTheirs={() => conflict.value = null}
      timeZone={browserZone()}
      onAddSubtask={(title) =>
        void addTask({ title }, { listHref: task.listHref, parent: task }).then((result) => {
          if (result.kind === WriteKind.Failed) toasts.error({ title: ``, body: result.message })
        })}
      // A refused delete is told by a toast, which shows on whatever page is open by then, and the
      // task comes back to the list. Once the editor has left, the answer moves no one anywhere.
      onDelete={async () => {
        deletingFrom.value = backHref
        try {
          if (await deleteWithUndo(task) && mounted.current) navigate(backHref)
        } finally {
          deletingFrom.value = null
        }
      }}
      deleting={deletingFrom.value !== null}
      navigate={navigate}
      leaveGuard={leaveGuard}
      backHref={backHref}
    />
  )
}
