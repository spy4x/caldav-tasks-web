/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { renderToString } from "preact-render-to-string"
import { AlarmRelated, AlarmTriggerKind } from "@spy4x/time/ical-tasks"
import { IcalDateKind } from "@spy4x/time/ical"
import { editTask } from "@spy4x/time/ical-tasks-edit"
import { dueLabel, floatingDue } from "./due-label.ts"
import {
  parseTask,
  PriorityBand,
  RepeatFrom,
  type Task,
  type TaskList,
  TaskStatus,
} from "@spy4x/time/ical-tasks-model"
import {
  type TaskDraft,
  TaskEditorScreen,
  type TaskEditorScreenProps,
} from "./task-editor-screen.tsx"
import { reminder } from "./task-fixtures.ts"
import { ScreenLayout } from "./task-screen.tsx"

const LISTS: TaskList[] = [
  { href: "/cal/home/", name: "Home", openCount: 3 },
  { href: "/cal/work/", name: "Work", openCount: 5 },
]

/** An invented task: due on a zoned time with seconds, a priority of 3 and two tags. */
function task(patch: Partial<Task> = {}): Task {
  return {
    uid: "uid-1",
    href: "/cal/home/uid-1.ics",
    etag: `"v1"`,
    ics: "",
    listHref: "/cal/home/",
    title: "Water the plants",
    notes: "Ferns need less.",
    status: TaskStatus.NeedsAction,
    priority: 3,
    due: { kind: IcalDateKind.Zoned, date: "2026-10-12", time: "09:30:15", tzid: "Europe/Berlin" },
    tags: ["home", "garden"],
    reminders: [],
    ...patch,
  }
}

function props(patch: Partial<TaskEditorScreenProps> = {}): TaskEditorScreenProps {
  return { task: task(), lists: LISTS, onSave: () => {}, navigate: () => {}, ...patch }
}

/** Renders the screen into a fresh DOM and hands the test a way to re-render it with new props. */
async function mount(
  test: (
    root: HTMLElement,
    window: Window,
    rerender: (next: TaskEditorScreenProps) => Promise<void>,
  ) => Promise<void>,
  initial: TaskEditorScreenProps,
): Promise<void> {
  const window = new Window({ url: "http://app.localhost/tasks/uid-1" })
  const own = {
    document: globalThis.document,
    HTMLAnchorElement: globalThis.HTMLAnchorElement,
    Element: globalThis.Element,
    FormData: globalThis.FormData,
    getComputedStyle: globalThis.getComputedStyle,
  }
  Object.assign(globalThis, {
    // `EnhancedForm` reads `new FormData(form)`, which Deno's own class refuses for a happy-dom form.
    FormData: window.FormData,
    document: window.document,
    HTMLAnchorElement: window.HTMLAnchorElement,
    Element: window.Element,
    // preact-ui's modal scroll lock reads it as a global.
    getComputedStyle: window.getComputedStyle.bind(window),
  })
  // `UnsavedGuard` reads the page's address from the `location` global, which Deno does not have.
  const ownLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", { value: window.location, configurable: true })
  const root = window.document.createElement("div") as unknown as HTMLElement
  window.document.body.append(root as never)
  const rerender = (next: TaskEditorScreenProps) =>
    act(() => render(<TaskEditorScreen {...next} />, root))
  try {
    await rerender(initial)
    await test(root, window, rerender)
  } finally {
    await act(() => render(null, root))
    Object.assign(globalThis, own)
    if (ownLocation) Object.defineProperty(globalThis, "location", ownLocation)
    else Reflect.deleteProperty(globalThis, "location")
    await window.happyDOM.close()
  }
}

const e2e = (root: ParentNode, name: string) =>
  root.querySelector(`[data-e2e="${name}"]`) as HTMLElement

/** Types into an input the way a person does: sets the value, then fires `input`. */
async function type(root: ParentNode, name: string, value: string): Promise<void> {
  const input = e2e(root, name) as HTMLInputElement
  await act(() => {
    input.value = value
    input.dispatchEvent(
      new (input.ownerDocument.defaultView!.Event as typeof Event)("input", { bubbles: true }),
    )
  })
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
    // `EnhancedForm` calls `onSubmit` one microtask after the submit event.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

Deno.test("every field has a visible label tied to its control", () => {
  const html = renderToString(<TaskEditorScreen {...props()} />)
  for (
    const [id, text] of [
      ["task-title", "Title"],
      ["task-notes", "Notes"],
      ["task-due-date", "Due date"],
      ["task-due-time", "Due time \\(optional\\)"],
      ["task-start-date", "Start date"],
      ["task-start-time", "Start time \\(optional\\)"],
      ["task-list", "List"],
      ["task-tags", "Tags"],
    ]
  ) {
    expect(html).toMatch(new RegExp(`<label[^>]*for="${id}"[^>]*>${text}`))
    expect(html).toMatch(new RegExp(`<(input|textarea|select)[^>]*id="${id}"`))
  }
  expect(html).toMatch(/<h1[^>]*>.*Edit task.*<\/h1>/)
})

Deno.test("the editor keeps the same side gutter as the list screens (#150)", () => {
  // The side padding classes on a screen's outermost element, such as `px-4` and `sm:px-6`.
  const gutter = (html: string) =>
    (html.match(/^<div class="([^"]*)"/)?.[1] ?? "").split(" ").filter((name) =>
      /(^|:)px-/.test(name)
    )
  const list = gutter(renderToString(<ScreenLayout header={null}>rows</ScreenLayout>))
  expect(list.length).toBeGreaterThan(0)
  expect(gutter(renderToString(<TaskEditorScreen {...props()} />))).toEqual(list)
})

Deno.test("the form shows the task's values, with the high band checked for a priority of 3", () => {
  const html = renderToString(<TaskEditorScreen {...props({ timeZone: "Europe/Berlin" })} />)
  expect(html).toContain(`value="Water the plants"`)
  expect(html).toContain(`value="2026-10-12"`)
  expect(html).toContain(`value="09:30"`)
  expect(html).toContain(`value="${PriorityBand.High}" checked`)
  expect(html.match(/ checked /g)).toHaveLength(1)
})

Deno.test("Save hands over the whole form, and untouched dates and priority come back exactly as stored", async () => {
  const saved: TaskDraft[] = []
  const stored = task()
  await mount(async (root) => {
    await type(root, "task-title", "  Water the ferns  ")
    await press(e2e(root, "task-save"))
    expect(saved).toHaveLength(1)
    expect(saved[0]).toEqual({
      title: "Water the ferns",
      notes: "Ferns need less.",
      due: stored.due!,
      start: null,
      priority: 3,
      listHref: "/cal/home/",
      tags: ["home", "garden"],
      repeatRule: null,
      repeatFrom: RepeatFrom.DueDate,
      reminders: [],
    })
    expect(saved[0].due).toBe(stored.due!)
  }, props({ task: stored, onSave: (draft) => saved.push(draft) }))
})

Deno.test("a new due time keeps the zone, a new date without a time becomes a plain date, and a cleared date becomes null", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    await type(root, "task-due-time", "11:45")
    await type(root, "task-start-date", "2026-10-10")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({
      kind: IcalDateKind.Zoned,
      date: "2026-10-12",
      time: "11:45:00",
      tzid: "Europe/Berlin",
    })
    expect(saved[0].start).toEqual({ kind: IcalDateKind.Date, date: "2026-10-10" })

    await type(root, "task-due-time", "")
    await type(root, "task-due-date", "")
    await press(e2e(root, "task-save"))
    expect(saved[1].due).toBeNull()
  }, props({ timeZone: "Europe/Berlin", onSave: (draft) => saved.push(draft) }))
})

Deno.test("picking a priority band saves its number: none 0, low 9, medium 5, high 1", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    const radio = (band: PriorityBand) =>
      root.querySelector(`input[name="priority"][value="${band}"]`) as HTMLInputElement
    await press(radio(PriorityBand.Low))
    await press(e2e(root, "task-save"))
    expect(saved[0].priority).toBe(9)

    await press(radio(PriorityBand.Medium))
    await press(e2e(root, "task-save"))
    expect(saved[1].priority).toBe(5)

    await press(radio(PriorityBand.None))
    await press(e2e(root, "task-save"))
    expect(saved[2].priority).toBe(0)

    await press(radio(PriorityBand.High))
    await press(e2e(root, "task-save"))
    expect(saved[3].priority).toBe(1)
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("an empty title is not sent: focus moves to the title, which names its error", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root, window) => {
    await type(root, "task-title", "   ")
    await press(e2e(root, "task-save"))
    expect(saved).toEqual([])
    const title = e2e(root, "task-title") as HTMLInputElement
    expect(window.document.activeElement?.id).toBe("task-title")
    expect(title.getAttribute("aria-invalid")).toBe("true")
    const message = window.document.getElementById(title.getAttribute("aria-describedby")!)
    expect(message?.textContent).toBe("Enter a title.")
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("with two fields in error, focus goes to the first one on the page", async () => {
  await mount(async (root, window) => {
    await type(root, "task-title", "")
    await type(root, "task-start-time", "08:00")
    await press(e2e(root, "task-save"))
    expect(window.document.activeElement?.id).toBe("task-title")
    expect((e2e(root, "task-start-date") as HTMLElement).getAttribute("aria-invalid")).toBe("true")
  }, props({ task: task({ title: "Water" }) }))
})

Deno.test("a time without a date is refused on the date field, and the next refusal focuses it again", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root, window) => {
    await type(root, "task-start-time", "08:00")
    await press(e2e(root, "task-save"))
    const date = e2e(root, "task-start-date") as HTMLInputElement
    expect(saved).toEqual([])
    expect(window.document.activeElement?.id).toBe(date.id)
    expect(root.textContent).toContain("Pick a start date for this time.")

    date.blur()
    await press(e2e(root, "task-save"))
    expect(window.document.activeElement?.id).toBe(date.id)
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("an error the caller passes (a refused save) is tied to its field and takes the focus", async () => {
  await mount(async (root, window, rerender) => {
    await rerender(props({ errors: { due: "The due date is before the start date." } }))
    const date = e2e(root, "task-due-date") as HTMLInputElement
    expect(window.document.activeElement?.id).toBe(date.id)
    const message = window.document.getElementById(date.getAttribute("aria-describedby")!)
    expect(message?.textContent).toBe("The due date is before the start date.")
    await rerender(props({ errors: { form: "The server is unreachable." } }))
    expect(e2e(root, "task-form-error").textContent).toBe("The server is unreachable.")
  }, props())
})

Deno.test("leaving with unsaved changes asks first, Stay keeps the page and Leave goes", async () => {
  const went: string[] = []
  await mount(async (root, window) => {
    // No change yet: Cancel goes straight away.
    await press(e2e(root, "task-cancel"))
    expect(went).toEqual(["/lists/home"])

    await type(root, "task-title", "Water the ferns")
    await press(e2e(root, "task-cancel"))
    expect(went).toEqual(["/lists/home"])
    const dialog = window.document.querySelector("dialog")!
    expect(dialog.textContent).toContain("Leave without saving?")

    const stay = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Stay")!
    await press(stay as never)
    expect(went).toEqual(["/lists/home"])

    await press(e2e(root, "task-cancel"))
    const leave = [...window.document.querySelectorAll("dialog button")]
      .find((b) => b.textContent === "Leave")!
    await press(leave as never)
    expect(went).toEqual(["/lists/home", "/lists/home"])
  }, props({ backHref: "/lists/home", navigate: (href) => went.push(href) }))
})

Deno.test("a saved version (new etag) resets the form, so it no longer counts as changed", async () => {
  const went: string[] = []
  const base = props({ navigate: (href) => went.push(href) })
  await mount(async (root, window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    await rerender({ ...base, task: task({ title: "Water the ferns", etag: `"v2"` }) })
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water the ferns")
    await press(e2e(root, "task-cancel"))
    expect(window.document.querySelector("dialog") === null).toBe(true)
    expect(went).toEqual(["/"])
  }, base)
})

Deno.test("Delete is in More actions, asks first, and only the confirmed Delete calls onDelete", async () => {
  let deleted = 0
  await mount(async (root, window) => {
    const more = root.querySelector(`[data-e2e="task-menu"]`) as HTMLElement
    expect(more.getAttribute("aria-label") ?? more.textContent).toContain("More actions")
    await press(more)
    await press(e2e(root, "task-delete"))
    expect(deleted).toBe(0)
    const dialog = window.document.querySelector(`[data-e2e="task-delete-dialog"]`)!
    expect(dialog.textContent).toContain(`"Water the plants" will be deleted.`)

    await press(
      [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Keep it") as never,
    )
    expect(deleted).toBe(0)
    expect(window.document.querySelector(`[data-e2e="task-delete-dialog"]`) === null).toBe(true)

    await press(more)
    await press(e2e(root, "task-delete"))
    const again = window.document.querySelector(`[data-e2e="task-delete-dialog"]`)!
    await press(
      [...again.querySelectorAll("button")].find((b) => b.textContent === "Delete") as never,
    )
    expect(deleted).toBe(1)
  }, props({ onDelete: () => deleted++ }))
})

/** Opens the delete question and returns its heading and its text. */
async function askDelete(root: Element, window: Window) {
  await press(root.querySelector(`[data-e2e="task-menu"]`) as HTMLElement)
  await press(e2e(root, "task-delete"))
  const dialog = window.document.querySelector(`[data-e2e="task-delete-dialog"]`)!
  return { heading: dialog.querySelector("h2")?.textContent, text: dialog.textContent ?? "" }
}

Deno.test("the delete question of a task with subtasks says how many go with it", async () => {
  await mount(async (root, window) => {
    const { heading, text } = await askDelete(root, window)
    expect(heading).toBe("Delete this task and its 3 subtasks?")
    expect(text).toContain(`"Water the plants" will be deleted with every subtask under it`)
  }, props({ onDelete: () => {}, subtaskCount: 3 }))
})

Deno.test("the delete question of a task with one subtask says 1 subtask", async () => {
  await mount(async (root, window) => {
    const { heading } = await askDelete(root, window)
    expect(heading).toBe("Delete this task and its 1 subtask?")
  }, props({ onDelete: () => {}, subtaskCount: 1 }))
})

Deno.test("the delete question of a task without subtasks names only the task", async () => {
  await mount(async (root, window) => {
    const { heading, text } = await askDelete(root, window)
    expect(heading).toBe("Delete this task?")
    expect(text).not.toContain("subtask")
  }, props({ onDelete: () => {}, subtaskCount: 0 }))
})

Deno.test("an open delete question follows the count when more subtasks are found", async () => {
  const asked: string[] = []
  const base = props({ onDelete: () => {}, subtaskCount: 1, onDeleteAsked: () => asked.push("x") })
  await mount(async (root, window, rerender) => {
    await askDelete(root, window)
    expect(asked).toEqual(["x"])
    await rerender({ ...base, subtaskCount: 2 })
    const dialog = window.document.querySelector(`[data-e2e="task-delete-dialog"]`)!
    expect(dialog.querySelector("h2")?.textContent).toBe("Delete this task and its 2 subtasks?")
  }, base)
})

Deno.test("without onDelete there is no More actions menu", () => {
  const html = renderToString(<TaskEditorScreen {...props()} />)
  expect(html).not.toContain(`data-e2e="task-menu"`)
})

const THEIRS = () => task({ etag: `"v2"`, title: "Water" })

Deno.test("a conflict shows Changed on another device and keeps what was typed until a choice is made", async () => {
  await mount(async (root, window, rerender) => {
    expect(window.document.querySelector(`[data-e2e="task-conflict-dialog"]`) === null).toBe(true)
    await type(root, "task-title", "Water the ferns")
    await rerender(props({ conflict: true, task: THEIRS() }))
    const dialog = window.document.querySelector(`[data-e2e="task-conflict-dialog"]`)!
    expect(dialog.textContent).toContain("Changed on another device")
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water the ferns")
  }, props())
})

Deno.test("Use theirs replaces the form with their version, and leaving then asks nothing", async () => {
  const chosen: string[] = []
  const went: string[] = []
  const base = props({
    onUseTheirs: () => chosen.push("theirs"),
    navigate: (href) => went.push(href),
  })
  await mount(async (root, window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    await rerender({ ...base, conflict: true, task: THEIRS() })
    await press(window.document.querySelector(`[data-e2e="task-conflict-use-theirs"]`) as never)
    expect(chosen).toEqual(["theirs"])
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water")

    await rerender({ ...base, conflict: false, task: THEIRS() })
    await press(e2e(root, "task-cancel"))
    expect(window.document.querySelector("dialog") === null).toBe(true)
    expect(went).toEqual(["/"])
  }, base)
})

Deno.test("Keep mine hands over the form as typed and leaves the form as it is", async () => {
  const kept: TaskDraft[] = []
  const base = props({ onKeepMine: (draft) => kept.push(draft) })
  await mount(async (root, window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    await rerender({ ...base, conflict: true, task: THEIRS() })
    await press(window.document.querySelector(`[data-e2e="task-conflict-keep-mine"]`) as never)
    expect(kept.map((draft) => draft.title)).toEqual(["Water the ferns"])

    await rerender({ ...base, conflict: false, task: THEIRS() })
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water the ferns")
  }, base)
})

Deno.test("their version arriving one render before the conflict leaves the typed title, and Keep mine hands it over", async () => {
  const kept: TaskDraft[] = []
  const base = props({ onKeepMine: (draft) => kept.push(draft) })
  await mount(async (root, window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    // The app caches their copy first; the conflict is reported a render later.
    await rerender({ ...base, task: THEIRS() })
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water the ferns")
    await rerender({ ...base, conflict: true, task: THEIRS() })
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water the ferns")
    await press(window.document.querySelector(`[data-e2e="task-conflict-keep-mine"]`) as never)
    expect(kept.map((draft) => draft.title)).toEqual(["Water the ferns"])
  }, base)
})

Deno.test("Use theirs takes their title when their version arrived one render before the conflict", async () => {
  const went: string[] = []
  const base = props({ navigate: (href) => went.push(href) })
  await mount(async (root, window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    await rerender({ ...base, task: THEIRS() })
    await rerender({ ...base, conflict: true, task: THEIRS() })
    await press(window.document.querySelector(`[data-e2e="task-conflict-use-theirs"]`) as never)
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water")

    await rerender({ ...base, conflict: false, task: THEIRS() })
    await press(e2e(root, "task-cancel"))
    expect(window.document.querySelector("dialog") === null).toBe(true)
    expect(went).toEqual(["/"])
  }, base)
})

Deno.test("a version from another device leaves typed notes alone, and Save hands over the version the form started from", async () => {
  const saved: { draft: TaskDraft; etag: string }[] = []
  const base = props({ onSave: (draft, from) => saved.push({ draft, etag: from.etag }) })
  await mount(async (root, _window, rerender) => {
    await type(root, "task-notes", "Ferns need more.")
    await rerender({ ...base, task: THEIRS() })
    expect((e2e(root, "task-notes") as HTMLTextAreaElement).value).toBe("Ferns need more.")
    await press(e2e(root, "task-save"))
    // The title is still the one the form started from, so the app's merge sees it as untouched.
    expect(saved.map((save) => [save.etag, save.draft.title, save.draft.notes])).toEqual([
      [`"v1"`, "Water the plants", "Ferns need more."],
    ])
  }, base)
})

Deno.test("typed notes stay when a title typed next to them happens to equal the other device's", async () => {
  const base = props()
  await mount(async (root, _window, rerender) => {
    await type(root, "task-title", "Water")
    await type(root, "task-notes", "Ferns need more.")
    await rerender({ ...base, task: THEIRS() })
    expect((e2e(root, "task-notes") as HTMLTextAreaElement).value).toBe("Ferns need more.")
  }, base)
})

Deno.test("untouched due and start dates are handed over as the form's starting version has them, not the newer one's", async () => {
  const saved: TaskDraft[] = []
  const start = {
    kind: IcalDateKind.Zoned,
    date: "2026-10-11",
    time: "08:15:30",
    tzid: "Europe/Berlin",
  }
  const first = task({ start })
  const base = props({ task: first, onSave: (draft) => saved.push(draft) })
  await mount(async (root, _window, rerender) => {
    await type(root, "task-notes", "Ferns need more.")
    const moved = { kind: IcalDateKind.Date, date: "2026-11-01" }
    await rerender({ ...base, task: task({ etag: `"v2"`, due: moved, start: moved }) })
    await press(e2e(root, "task-save"))
    expect(saved.map((draft) => [draft.due, draft.start])).toEqual([[first.due, start]])
  }, base)
})

Deno.test("an untouched form takes a version from another device, and Save then starts from it", async () => {
  const saved: { draft: TaskDraft; etag: string }[] = []
  const base = props({ onSave: (draft, from) => saved.push({ draft, etag: from.etag }) })
  await mount(async (root, _window, rerender) => {
    await rerender({ ...base, task: THEIRS() })
    expect((e2e(root, "task-title") as HTMLInputElement).value).toBe("Water")
    await press(e2e(root, "task-save"))
    expect(saved.map((save) => [save.etag, save.draft.title])).toEqual([[`"v2"`, "Water"]])
  }, base)
})

Deno.test("typing their value back by hand lets the form catch up with their version", async () => {
  const saved: { draft: TaskDraft; etag: string }[] = []
  const base = props({ onSave: (draft, from) => saved.push({ draft, etag: from.etag }) })
  const theirs = () => task({ etag: `"v2"`, title: "Water", notes: "Twice a week." })
  await mount(async (root, _window, rerender) => {
    await type(root, "task-title", "Water the ferns")
    await rerender({ ...base, task: theirs() })
    expect((e2e(root, "task-notes") as HTMLTextAreaElement).value).toBe("Ferns need less.")
    await type(root, "task-title", "Water")
    expect((e2e(root, "task-notes") as HTMLTextAreaElement).value).toBe("Twice a week.")
    await press(e2e(root, "task-save"))
    expect(saved.map((save) => save.etag)).toEqual([`"v2"`])
  }, base)
})

Deno.test("the subtask form sits outside the editor's form, so Enter in it cannot save the task", async () => {
  await mount(async (root) => {
    const editor = e2e(root, "task-save").closest("form")!
    const subtaskForm = e2e(root, "task-subtask-form")
    expect(editor.contains(subtaskForm as never)).toBe(false)
    expect(subtaskForm.tagName).toBe("FORM")
    expect(root.querySelectorAll("form").length).toBe(2)
  }, props({ onAddSubtask: () => {} }))
})

/**
 * An invented Tasks.org task due 18:00 in its own zone, Europe/Berlin, with the zone's
 * `VTIMEZONE`, read by a viewer in Bangkok (UTC+7, no clock changes): it is 23:00 there.
 */
function berlinTask(dueLine = "DUE;TZID=Europe/Berlin:20261020T180000"): Task {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:+//IDN tasks.org//android-150904//EN",
    "BEGIN:VTODO",
    "UID:uid-berlin",
    "DTSTAMP:20261001T080000Z",
    "SUMMARY:Call the bakery",
    dueLine,
    "END:VTODO",
    "BEGIN:VTIMEZONE",
    "TZID:Europe/Berlin",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0200",
    "TZNAME:CEST",
    "DTSTART:19700329T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0200",
    "TZOFFSETTO:+0100",
    "TZNAME:CET",
    "DTSTART:19701025T030000",
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
    "END:VCALENDAR",
    "",
  ].join("\r\n")
  const parsed = parseTask({
    href: "/cal/home/uid-berlin.ics",
    etag: `"v1"`,
    listHref: "/cal/home/",
    ics,
  })
  if (!parsed.success) throw new Error(parsed.error)
  return parsed.output
}

const BANGKOK = "Asia/Bangkok"
const NOW = new Date("2026-10-15T05:00:00Z")

Deno.test("a zoned time is shown in the given zone, at the time the list shows (#99)", async () => {
  const stored = berlinTask()
  await mount(async (root) => {
    expect((e2e(root, "task-due-date") as HTMLInputElement).value).toBe("2026-10-20")
    expect((e2e(root, "task-due-time") as HTMLInputElement).value).toBe("23:00")
    expect(dueLabel(stored.due!, NOW, BANGKOK).text).toBe("Tue 20 Oct 23:00")
  }, props({ task: stored, timeZone: BANGKOK }))
})

Deno.test("a zoned time typed in the given zone is saved in the task's own zone, so the list shows it as typed (#99)", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    await type(root, "task-due-time", "22:00")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({
      kind: IcalDateKind.Zoned,
      date: "2026-10-20",
      time: "17:00:00",
      tzid: "Europe/Berlin",
    })
    expect(dueLabel(saved[0].due!, NOW, BANGKOK).text).toBe("Tue 20 Oct 22:00")
  }, props({ task: berlinTask(), timeZone: BANGKOK, onSave: (draft) => saved.push(draft) }))
})

Deno.test("a zoned time edited in another zone is written with the task's TZID and keeps its VTIMEZONE (#99)", async () => {
  const saved: TaskDraft[] = []
  const stored = berlinTask()
  await mount(async (root) => {
    await type(root, "task-due-time", "22:00")
    await press(e2e(root, "task-save"))
  }, props({ task: stored, timeZone: BANGKOK, onSave: (draft) => saved.push(draft) }))
  const edited = editTask(stored, { due: saved[0].due }, NOW)
  if (!edited.success) throw new Error(edited.error)
  expect(edited.output.ics).toContain("DUE;TZID=Europe/Berlin:20261020T170000\r\n")
  expect(edited.output.ics).toContain("BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\n")
})

Deno.test("a zoned time moved past its zone's clock change takes the new offset, so the list still shows the typed time (#99)", async () => {
  const saved: TaskDraft[] = []
  // 18:00 CEST (UTC+2) on Saturday is 23:00 in Bangkok; Berlin falls back to CET (UTC+1) on Sunday.
  const stored = berlinTask("DUE;TZID=Europe/Berlin:20261024T180000")
  await mount(async (root) => {
    expect((e2e(root, "task-due-time") as HTMLInputElement).value).toBe("23:00")
    await type(root, "task-due-date", "2026-10-26")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({
      kind: IcalDateKind.Zoned,
      date: "2026-10-26",
      time: "17:00:00",
      tzid: "Europe/Berlin",
    })
    expect(dueLabel(saved[0].due!, NOW, BANGKOK).text).toBe("Mon 26 Oct 23:00")
  }, props({ task: stored, timeZone: BANGKOK, onSave: (draft) => saved.push(draft) }))
})

Deno.test("a zoned time whose TZID is a Windows zone name is shown and saved on the given zone's clock too", async () => {
  const saved: TaskDraft[] = []
  const due = { kind: IcalDateKind.Zoned, date: "2026-10-20", time: "18:00:00" }
  const windows = task({ due: { ...due, tzid: "W. Europe Standard Time" } })
  await mount(async (root) => {
    expect((e2e(root, "task-due-time") as HTMLInputElement).value).toBe("23:00")
    await type(root, "task-due-time", "22:00")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({ ...due, time: "17:00:00", tzid: "W. Europe Standard Time" })
  }, props({ task: windows, timeZone: BANGKOK, onSave: (draft) => saved.push(draft) }))
})

const UTC_DUE = (): Task =>
  task({ due: { kind: IcalDateKind.Utc, date: "2026-10-12", time: "23:30:00" } })

Deno.test("a UTC time is shown in the given zone, and an untouched one is saved exactly as stored", async () => {
  const saved: TaskDraft[] = []
  const stored = UTC_DUE()
  await mount(async (root) => {
    expect((e2e(root, "task-due-date") as HTMLInputElement).value).toBe("2026-10-13")
    expect((e2e(root, "task-due-time") as HTMLInputElement).value).toBe("08:30")
    await type(root, "task-title", "Water")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toBe(stored.due!)
  }, props({ task: stored, timeZone: "Asia/Tokyo", onSave: (draft) => saved.push(draft) }))
})

Deno.test("a UTC time edited in the given zone is written back as UTC", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    await type(root, "task-due-time", "09:00")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({ kind: IcalDateKind.Utc, date: "2026-10-13", time: "00:00:00" })

    await type(root, "task-due-date", "2026-10-14")
    await type(root, "task-due-time", "06:15")
    await press(e2e(root, "task-save"))
    expect(saved[1].due).toEqual({ kind: IcalDateKind.Utc, date: "2026-10-13", time: "21:15:00" })
  }, props({ task: UTC_DUE(), timeZone: "Asia/Tokyo", onSave: (draft) => saved.push(draft) }))
})

Deno.test("a floating time is shown and saved as written whatever zone is given", async () => {
  const saved: TaskDraft[] = []
  const floating = task({
    due: { kind: IcalDateKind.Floating, date: "2026-10-12", time: "09:30:00" },
  })
  await mount(async (root) => {
    expect((e2e(root, "task-due-time") as HTMLInputElement).value).toBe("09:30")
    await type(root, "task-due-time", "10:00")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual({
      kind: IcalDateKind.Floating,
      date: "2026-10-12",
      time: "10:00:00",
    })
  }, props({ task: floating, timeZone: "Asia/Tokyo", onSave: (draft) => saved.push(draft) }))
})

Deno.test("a time set on a task with no time is saved as a floating wall clock, as quick add writes it", async () => {
  const saved: TaskDraft[] = []
  const timeless = task({ due: { kind: IcalDateKind.Date, date: "2026-10-12" } })
  await mount(async (root) => {
    await type(root, "task-due-time", "15:00")
    await press(e2e(root, "task-save"))
    expect(saved[0].due).toEqual(floatingDue("2026-10-12", "15:00"))
    expect(saved[0].due).toEqual({
      kind: IcalDateKind.Floating,
      date: "2026-10-12",
      time: "15:00:00",
    })
  }, props({ task: timeless, timeZone: "Asia/Tokyo", onSave: (draft) => saved.push(draft) }))
})

/** Picks an option of a select the way a person does: sets the value, then fires `change`. */
async function choose(root: ParentNode, name: string, value: string): Promise<void> {
  const select = e2e(root, name) as HTMLSelectElement
  await act(() => {
    select.value = value
    select.dispatchEvent(
      new (select.ownerDocument.defaultView!.Event as typeof Event)("change", { bubbles: true }),
    )
  })
}

/** Saves the form as it stands and hands back what the screen sent. */
async function saveDraft(root: ParentNode, saved: TaskDraft[]): Promise<TaskDraft> {
  await press(e2e(root, "task-save"))
  return saved.at(-1)!
}

Deno.test("a plain repeat rule shows as its frequency and interval, and no rule as Does not repeat", () => {
  const weekly = renderToString(
    <TaskEditorScreen {...props({ task: task({ repeatRule: "FREQ=WEEKLY;INTERVAL=2" }) })} />,
  )
  expect(weekly).toMatch(/<option selected value="2">Weekly</)
  expect(weekly).toMatch(/name="task-repeat-interval"[^>]*value="2"/)
  expect(weekly).toMatch(/data-e2e="task-repeat-label">Every 2 weeks</)

  const none = renderToString(<TaskEditorScreen {...props()} />)
  expect(none).toMatch(/<option selected value="none">Does not repeat</)
  expect(none).not.toContain("task-repeat-interval")
})

Deno.test("a rule the control cannot build is shown in words and saved back exactly as read", async () => {
  const saved: TaskDraft[] = []
  const rule = "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15"
  await mount(async (root) => {
    expect((e2e(root, "task-repeat-freq") as HTMLSelectElement).value).toBe("custom")
    expect(e2e(root, "task-repeat-label").textContent).toBe("Every 2 months on day 15")
    expect(root.querySelector(`[data-e2e="task-repeat-interval"]`) === null).toBe(true)
    expect((await saveDraft(root, saved)).repeatRule).toBe(rule)
  }, props({ task: task({ repeatRule: rule }), onSave: (draft) => saved.push(draft) }))

  const odd = renderToString(
    <TaskEditorScreen {...props({ task: task({ repeatRule: "FREQ=SECONDLY;BYSETPOS=1" }) })} />,
  )
  expect(odd).toContain(">FREQ=SECONDLY;BYSETPOS=1<")
})

Deno.test("picking a frequency and an interval writes the rule, and Does not repeat clears it", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    expect((await saveDraft(root, saved)).repeatRule).toBeNull()
    await choose(root, "task-repeat-freq", "2")
    await type(root, "task-repeat-interval", "3")
    expect((await saveDraft(root, saved)).repeatRule).toBe("FREQ=WEEKLY;INTERVAL=3")
    // A month is a different unit: the interval the person typed carries over.
    await choose(root, "task-repeat-freq", "3")
    expect((await saveDraft(root, saved)).repeatRule).toBe("FREQ=MONTHLY;INTERVAL=3")
    await choose(root, "task-repeat-freq", "none")
    expect((await saveDraft(root, saved)).repeatRule).toBeNull()
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("an interval that is not a whole number of 1 or more does not change the rule", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    for (const bad of ["0", "-2", "1.5", ""]) {
      await type(root, "task-repeat-interval", bad)
      // The label is written from the rule itself, so it shows whether the rule moved.
      expect(e2e(root, "task-repeat-label").textContent).toBe("Every 4 days")
    }
  }, props({ task: task({ repeatRule: "FREQ=DAILY;INTERVAL=4" }), onSave: (d) => saved.push(d) }))
})

const NEEDS_DUE = "Pick a due date. A repeating task counts its next date from it."

/** The text the due date field names as its description, or `undefined` when it names none. */
function dueDateMessage(root: ParentNode, window: Window): string | undefined {
  const described = e2e(root, "task-due-date").getAttribute("aria-describedby")
  return described ? window.document.getElementById(described)?.textContent : undefined
}

Deno.test("a new repeat on a task with no due date is refused on the due date field, which takes the focus, and a start date is not enough", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root, window) => {
    await type(root, "task-due-date", "")
    await type(root, "task-due-time", "")
    await type(root, "task-start-date", "2026-10-13")
    await choose(root, "task-repeat-freq", "1")
    await press(e2e(root, "task-save"))
    expect(saved).toHaveLength(0)
    const due = e2e(root, "task-due-date")
    expect(due.getAttribute("aria-invalid")).toBe("true")
    expect(dueDateMessage(root, window)).toBe(NEEDS_DUE)
    expect(window.document.activeElement?.id).toBe(due.id)
    // The repeat control itself is not marked: the date is what is missing.
    expect(e2e(root, "task-repeat-freq").getAttribute("aria-invalid")).toBeNull()

    await type(root, "task-due-date", "2026-10-14")
    expect((await saveDraft(root, saved)).repeatRule).toBe("FREQ=DAILY;INTERVAL=1")
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("clearing the due date of a repeating task is refused on the due date field", async () => {
  const saved: TaskDraft[] = []
  await mount(
    async (root, window) => {
      await type(root, "task-due-date", "")
      await type(root, "task-due-time", "")
      await press(e2e(root, "task-save"))
      expect(saved).toHaveLength(0)
      expect(dueDateMessage(root, window)).toBe(NEEDS_DUE)
      expect(window.document.activeElement?.id).toBe(e2e(root, "task-due-date").id)

      // Without the repeat, the task may lose its due date.
      await choose(root, "task-repeat-freq", "none")
      expect((await saveDraft(root, saved)).due).toBeNull()
    },
    props({
      task: task({ repeatRule: "FREQ=WEEKLY;INTERVAL=1" }),
      onSave: (draft) => saved.push(draft),
    }),
  )
})

const repeatFrom = (root: ParentNode, from: RepeatFrom) =>
  root.querySelector(`input[name="repeat-from"][value="${from}"]`) as HTMLInputElement | null

Deno.test("the choice of what the next date is counted from shows only for a repeating task, as a named group that starts on the due date", async () => {
  await mount(async (root) => {
    expect(root.querySelector(`[data-e2e="task-repeat-from"]`) === null).toBe(true)

    await choose(root, "task-repeat-freq", "2")
    const group = e2e(root, "task-repeat-from")
    expect(group.tagName).toBe("FIELDSET")
    expect(group.querySelector("legend")?.textContent).toBe("Count the next date")
    expect(repeatFrom(root, RepeatFrom.DueDate)!.checked).toBe(true)
    expect(repeatFrom(root, RepeatFrom.Completion)!.checked).toBe(false)
    expect(repeatFrom(root, RepeatFrom.Completion)!.closest("label")?.textContent).toBe(
      "From the day it is completed",
    )

    await choose(root, "task-repeat-freq", "none")
    expect(root.querySelector(`[data-e2e="task-repeat-from"]`) === null).toBe(true)
  }, props())
})

Deno.test("picking From the day it is completed keeps the focus on it and Save hands the choice over; removing the repeat hands over the due date again", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root, window) => {
    await type(root, "task-title", "Water the ferns")
    await choose(root, "task-repeat-freq", "2")
    expect((await saveDraft(root, saved)).repeatFrom).toBe(RepeatFrom.DueDate)

    const completion = repeatFrom(root, RepeatFrom.Completion)!
    completion.focus()
    await press(completion)
    expect(completion.checked).toBe(true)
    expect(window.document.activeElement === (completion as unknown)).toBe(true)
    const draft = await saveDraft(root, saved)
    expect(draft.title).toBe("Water the ferns")
    expect(draft.repeatRule).toBe("FREQ=WEEKLY;INTERVAL=1")
    expect(draft.repeatFrom).toBe(RepeatFrom.Completion)

    await choose(root, "task-repeat-freq", "none")
    const plain = await saveDraft(root, saved)
    expect(plain.repeatRule).toBeNull()
    expect(plain.repeatFrom).toBe(RepeatFrom.DueDate)
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("a task that counts from completion opens on that choice, and picking the due date hands that over", async () => {
  const saved: TaskDraft[] = []
  await mount(
    async (root) => {
      expect(repeatFrom(root, RepeatFrom.Completion)!.checked).toBe(true)
      expect((await saveDraft(root, saved)).repeatFrom).toBe(RepeatFrom.Completion)
      await press(repeatFrom(root, RepeatFrom.DueDate)!)
      expect((await saveDraft(root, saved)).repeatFrom).toBe(RepeatFrom.DueDate)
    },
    props({
      task: task({ repeatRule: "FREQ=WEEKLY;INTERVAL=1", repeatFrom: RepeatFrom.Completion }),
      onSave: (draft) => saved.push(draft),
    }),
  )
})

const END_DUE = reminder("-PT15M", AlarmRelated.End)
const fixedAt = (time: string) => ({
  trigger: time,
  alarm: {
    kind: AlarmTriggerKind.Absolute as const,
    at: { kind: IcalDateKind.Utc, date: "2026-10-10", time: "08:00:00" },
  },
})

Deno.test("reminders are listed in words, each with a Remove button named for it", () => {
  const html = renderToString(
    <TaskEditorScreen
      {...props({
        task: task({ reminders: [END_DUE, reminder("-PT1H"), fixedAt("20261010T080000Z")] }),
        timeZone: "Asia/Ho_Chi_Minh",
      })}
    />,
  )
  expect(html).toMatch(/<h2[^>]*>Reminders<\/h2>/)
  // Counted from due is not counted from start, and a fixed moment reads in the viewer's zone.
  expect(html).toContain("15 minutes before due")
  expect(html).toContain("1 hour before start")
  expect(html).toContain("15:00")
  expect(html.match(/data-e2e="task-reminder-remove"/g)).toHaveLength(3)
  expect(html).toContain(`aria-label="Remove reminder: 15 minutes before due"`)
  expect(renderToString(<TaskEditorScreen {...props()} />)).toContain("No reminders.")
})

Deno.test("adding and removing reminders sends the whole list, untouched ones as they were read", async () => {
  const saved: TaskDraft[] = []
  await mount(
    async (root) => {
      expect((await saveDraft(root, saved)).reminders).toEqual([{ trigger: END_DUE.alarm }])
      await type(root, "task-reminders-amount", "2")
      await choose(root, "task-reminders-unit", "H")
      await press(e2e(root, "task-reminder-add"))
      await choose(root, "task-reminders-anchor", "at-start")
      await press(e2e(root, "task-reminder-add"))
      const added = await saveDraft(root, saved)
      expect(added.reminders).toEqual([
        { trigger: END_DUE.alarm },
        {
          trigger: {
            kind: AlarmTriggerKind.Relative,
            duration: "-PT2H",
            related: AlarmRelated.End,
          },
        },
        {
          trigger: {
            kind: AlarmTriggerKind.Relative,
            duration: "PT0S",
            related: AlarmRelated.Start,
          },
        },
      ])
      expect(root.querySelectorAll(`[data-e2e="task-reminder"]`)).toHaveLength(3)

      const remove = (at: number) =>
        press(root.querySelectorAll(`[data-e2e="task-reminder-remove"]`)[at] as HTMLElement)
      // The middle one goes: the others stay, in order.
      await remove(1)
      expect((await saveDraft(root, saved)).reminders).toEqual([
        added.reminders[0],
        added.reminders[2],
      ])
      await remove(1)
      await remove(0)
      expect((await saveDraft(root, saved)).reminders).toEqual([])
    },
    props({
      task: task({
        start: { kind: IcalDateKind.Date, date: "2026-10-11" },
        reminders: [END_DUE],
      }),
      onSave: (draft) => saved.push(draft),
    }),
  )
})

Deno.test("a fixed reminder time is typed in the viewer's zone and written as UTC", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    await choose(root, "task-reminders-anchor", "fixed")
    await type(root, "task-reminders-moment", "2026-10-10T15:00")
    await press(e2e(root, "task-reminder-add"))
    expect(e2e(root, "task-reminder-label").textContent).toContain("15:00")
    expect((await saveDraft(root, saved)).reminders[0].trigger).toEqual({
      kind: AlarmTriggerKind.Absolute,
      at: { kind: IcalDateKind.Utc, date: "2026-10-10", time: "08:00:00" },
    })
  }, props({ timeZone: "Asia/Ho_Chi_Minh", onSave: (draft) => saved.push(draft) }))
})

/** The text of the element(s) a control's `aria-describedby` points at. */
function describedBy(control: HTMLElement): string {
  const ids = (control.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  return ids.map((id) => control.ownerDocument.getElementById(id)?.textContent ?? "").join(" ")
}

Deno.test("a reminder counted from a date the task does not have, or with a bad amount or time, is not added, and the error belongs to its control", async () => {
  await mount(async (root) => {
    const none = () => expect(root.querySelectorAll(`[data-e2e="task-reminder"]`)).toHaveLength(0)
    // The task has a due date but no start date.
    const anchor = e2e(root, "task-reminders-anchor")
    await choose(root, "task-reminders-anchor", "before-start")
    await press(e2e(root, "task-reminder-add"))
    expect(anchor.getAttribute("aria-invalid")).toBe("true")
    expect(describedBy(anchor)).toContain("Set a start date first")
    none()

    await choose(root, "task-reminders-anchor", "before-due")
    expect(anchor.getAttribute("aria-invalid")).toBeNull()
    await type(root, "task-reminders-amount", "0")
    await press(e2e(root, "task-reminder-add"))
    const amount = e2e(root, "task-reminders-amount")
    expect(amount.getAttribute("aria-invalid")).toBe("true")
    expect(describedBy(amount)).toContain("whole number")
    expect(anchor.getAttribute("aria-invalid")).toBeNull()
    none()

    await choose(root, "task-reminders-anchor", "fixed")
    await press(e2e(root, "task-reminder-add"))
    const moment = e2e(root, "task-reminders-moment")
    expect(moment.getAttribute("aria-invalid")).toBe("true")
    expect(describedBy(moment)).toContain("Pick the date and time")
    none()
  }, props())
})

Deno.test("after Remove, focus goes to the next reminder's Remove button, then the previous one, then the add row", async () => {
  await mount(
    async (root) => {
      const buttons = () =>
        [...root.querySelectorAll(`[data-e2e="task-reminder-remove"]`)] as HTMLElement[]
      // Compared by position, not as elements: a failing comparison of two DOM nodes never
      // finishes printing them.
      const focusedRemove = () => buttons().indexOf(root.ownerDocument.activeElement as HTMLElement)
      await press(buttons()[1])
      // The third reminder moved up into the removed one's place.
      expect(buttons()).toHaveLength(2)
      expect(focusedRemove()).toBe(1)
      await press(buttons()[1])
      // Nothing follows, so the one before takes focus.
      expect(focusedRemove()).toBe(0)
      await press(buttons()[0])
      expect(buttons()).toHaveLength(0)
      expect(root.ownerDocument.activeElement?.getAttribute("data-e2e")).toBe(
        "task-reminders-anchor",
      )
    },
    props({
      task: task({ reminders: [END_DUE, reminder("-PT1H"), reminder("-P1D")] }),
    }),
  )
})

Deno.test("a title-only save of a repeating task with no dates goes through, but a new rule on it is refused on the due date", async () => {
  const saved: TaskDraft[] = []
  const undated = task({
    due: undefined,
    repeatRule: "FREQ=WEEKLY;INTERVAL=1",
  })
  await mount(async (root, window) => {
    await type(root, "task-title", "Renamed")
    const draft = await saveDraft(root, saved)
    expect(draft.title).toBe("Renamed")
    expect(draft.repeatRule).toBe("FREQ=WEEKLY;INTERVAL=1")
    expect(root.textContent).not.toContain(NEEDS_DUE)

    await choose(root, "task-repeat-freq", "1")
    await press(e2e(root, "task-save"))
    expect(saved).toHaveLength(1)
    expect(dueDateMessage(root, window)).toBe(NEEDS_DUE)
  }, props({ task: undated, onSave: (d) => saved.push(d) }))
})

Deno.test("rules with an end date or a count open in the end control, and keep their end when saved", async () => {
  for (
    const [rule, end, shown] of [
      ["FREQ=WEEKLY;INTERVAL=2;UNTIL=20261231T000000Z", "date", "task-repeat-until"],
      ["FREQ=DAILY;INTERVAL=1;COUNT=5", "count", "task-repeat-count"],
    ]
  ) {
    const saved: TaskDraft[] = []
    await mount(async (root) => {
      expect((e2e(root, "task-repeat-freq") as HTMLSelectElement).value).not.toBe("custom")
      expect((e2e(root, "task-repeat-end") as HTMLSelectElement).value).toBe(end)
      expect(e2e(root, shown) !== null).toBe(true)
      expect((await saveDraft(root, saved)).repeatRule).toBe(rule)
    }, props({ task: task({ repeatRule: rule }), onSave: (draft) => saved.push(draft) }))
  }
})

Deno.test("an end date is written in the form of the task's date, in the editor's zone, and the last day is the chosen one", async () => {
  const cases: Array<[string, Partial<Task>, string, string?]> = [
    // A date: a date.
    [
      "a date",
      { due: { kind: IcalDateKind.Date, date: "2019-12-31" } },
      "FREQ=DAILY;UNTIL=20200101;INTERVAL=1",
    ],
    // A time set in this app is floating: a floating end, whatever the zone says about UTC.
    [
      "floating",
      { due: { kind: IcalDateKind.Floating, date: "2019-12-31", time: "20:00:00" } },
      "FREQ=DAILY;UNTIL=20200101T235959;INTERVAL=1",
    ],
    // UTC: the end of 1 January in Los Angeles is already 2 January in UTC.
    [
      "utc",
      { due: { kind: IcalDateKind.Utc, date: "2019-12-31", time: "20:00:00" } },
      "FREQ=DAILY;UNTIL=20200102T075959Z;INTERVAL=1",
    ],
    // Zoned: the task's own zone, not the editor's.
    [
      "zoned",
      {
        due: { kind: IcalDateKind.Zoned, date: "2019-12-31", time: "09:00:00", tzid: "Asia/Tokyo" },
      },
      "FREQ=DAILY;UNTIL=20200101T145959Z;INTERVAL=1",
    ],
  ]
  for (const [name, patch, expected] of cases) {
    const saved: TaskDraft[] = []
    await mount(
      async (root) => {
        await choose(root, "task-repeat-end", "date")
        await type(root, "task-repeat-until", "2020-01-01")
        const rule = (await saveDraft(root, saved)).repeatRule
        expect([name, rule]).toEqual([name, expected])
      },
      props({
        task: task({ ...patch, repeatRule: "FREQ=DAILY;INTERVAL=1" }),
        timeZone: "America/Los_Angeles",
        onSave: (draft) => saved.push(draft),
      }),
    )
  }
})

Deno.test("a time typed into a date-only task makes its end date floating", async () => {
  const saved: TaskDraft[] = []
  await mount(
    async (root) => {
      await type(root, "task-due-time", "07:00")
      await choose(root, "task-repeat-end", "date")
      await type(root, "task-repeat-until", "2020-01-01")
      expect((await saveDraft(root, saved)).repeatRule).toBe(
        "FREQ=DAILY;UNTIL=20200101T235959;INTERVAL=1",
      )
    },
    props({
      task: task({
        due: { kind: IcalDateKind.Date, date: "2019-12-31" },
        repeatRule: "FREQ=DAILY;INTERVAL=1",
      }),
      timeZone: "Asia/Tokyo",
      onSave: (draft) => saved.push(draft),
    }),
  )
})

Deno.test("Enter in the amount box adds the reminder and does not save the task", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    const amount = e2e(root, "task-reminders-amount")
    await act(() => {
      amount.dispatchEvent(
        new (amount.ownerDocument.defaultView!.KeyboardEvent as typeof KeyboardEvent)("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(root.querySelectorAll(`[data-e2e="task-reminder"]`)).toHaveLength(1)
    expect(saved).toHaveLength(0)
  }, props({ onSave: (draft) => saved.push(draft) }))
})

Deno.test("subtasks are listed, and Add subtask sends the trimmed title and clears the field", async () => {
  const added: string[] = []
  const subtasks = [
    task({ uid: "s1", title: "Buy soil", parentUid: "uid-1" }),
    task({ uid: "s2", title: "Find can", status: TaskStatus.Completed }),
  ]
  await mount(async (root) => {
    const items = [...root.querySelectorAll(`[data-e2e="task-subtask"]`)]
    expect(items.map((item) => item.textContent)).toEqual(["Buy soil", "Find can(done)"])
    expect(items[1].className).toContain("line-through")

    await type(root, "task-subtask-title", "   ")
    await press(e2e(root, "task-subtask-add"))
    expect(added).toEqual([])

    await type(root, "task-subtask-title", "  Pick a pot ")
    await press(e2e(root, "task-subtask-add"))
    expect(added).toEqual(["Pick a pot"])
    expect((e2e(root, "task-subtask-title") as HTMLInputElement).value).toBe("")
  }, props({ subtasks, onAddSubtask: (title) => added.push(title) }))
})

Deno.test("a running save disables the form, shows the wait on Save and sends nothing more", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root) => {
    const button = e2e(root, "task-save") as HTMLButtonElement
    expect(button.getAttribute("aria-busy")).toBe("true")
    expect((root.querySelector("fieldset") as HTMLFieldSetElement).disabled).toBe(true)
    const form = root.querySelector("form")!
    await act(() => {
      form.requestSubmit()
    })
    expect(saved).toEqual([])
  }, props({ saving: true, onSave: (draft) => saved.push(draft) }))
})

Deno.test("the list choice offers every list and saves the picked one", async () => {
  const saved: TaskDraft[] = []
  await mount(async (root, window) => {
    const select = e2e(root, "task-list") as HTMLSelectElement
    expect([...select.options].map((option) => option.textContent)).toEqual(["Home", "Work"])
    await act(() => {
      select.value = "/cal/work/"
      select.dispatchEvent(new window.Event("change", { bubbles: true }) as never)
    })
    await press(e2e(root, "task-save"))
    expect(saved[0].listHref).toBe("/cal/work/")
  }, props({ onSave: (draft) => saved.push(draft) }))
})
