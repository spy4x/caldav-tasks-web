/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { mount, must, texts } from "./mount.test.tsx"
import { makeTask } from "./task-fixtures.ts"
import { TaskTree } from "./task-tree.tsx"
import { buildTree } from "@spy4x/platform/universal/ical-tasks-view"

const NOW = new Date(`2026-10-08T09:00:00Z`)
const TASKS = [
  makeTask(`p`, `Paint the room`, { sortOrder: 1 }),
  makeTask(`c1`, `Buy paint`, { parentUid: `p`, sortOrder: 1 }),
  makeTask(`g`, `Check the shade`, { parentUid: `c1`, sortOrder: 1 }),
  makeTask(`c2`, `Tape the edges`, { parentUid: `p`, sortOrder: 2 }),
  makeTask(`o`, `Fix the door`, { sortOrder: 2 }),
]
const tree = (collapsed?: ReadonlySet<string>) => (
  <TaskTree
    label="Tasks"
    nodes={buildTree(TASKS, `UTC`)}
    zone="UTC"
    now={NOW}
    collapsed={collapsed}
    onComplete={() => {}}
    onOpen={() => {}}
  />
)
const titles = (root: ParentNode) => texts(root, `[data-e2e="task-open"]`)

Deno.test("subtasks are listed under their parent, indented by depth", async () => {
  await mount(tree(), async ({ root }) => {
    expect(titles(root)).toEqual([
      `Paint the room`,
      `Buy paint`,
      `Check the shade`,
      `Tape the edges`,
      `Fix the door`,
    ])
    const indent = [...root.querySelectorAll(`[data-e2e="task-indent"]`)].map((space) =>
      space.className.match(/ w-\d+/)?.[0].trim()
    )
    expect(indent).toEqual([`w-0`, `w-3`, `w-6`, `w-3`, `w-0`])
  })
})

Deno.test("a collapsed task hides all its descendants and its expander says Show", async () => {
  await mount(tree(new Set([`p`])), async ({ root }) => {
    expect(titles(root)).toEqual([`Paint the room`, `Fix the door`])
    const expander = must<HTMLButtonElement>(root, `[data-e2e="task-expand"]`)
    expect(expander.getAttribute(`aria-expanded`)).toBe(`false`)
    expect(expander.getAttribute(`aria-label`)).toBe(`Show 3 subtasks of Paint the room`)
  })
})

Deno.test("the expander button collapses the subtasks and a second press expands them", async () => {
  await mount(tree(), async ({ root, act }) => {
    const expander = must<HTMLButtonElement>(root, `[data-e2e="task-expand"]`)
    await act(() => expander.click())
    expect(titles(root)).toEqual([`Paint the room`, `Fix the door`])
    await act(() => expander.click())
    expect(titles(root)).toHaveLength(5)
  })
})

Deno.test("Left Arrow on a row collapses its subtasks and Right Arrow expands them", async () => {
  await mount(tree(), async ({ root, window, act }) => {
    const parent = must<HTMLButtonElement>(root, `[data-task-uid="p"] [data-e2e="task-open"]`)
    const key = (key: string) =>
      act(() => {
        parent.dispatchEvent(new window.KeyboardEvent(`keydown`, { key, bubbles: true }) as never)
      })
    await key(`ArrowLeft`)
    expect(titles(root)).toEqual([`Paint the room`, `Fix the door`])
    await key(`ArrowRight`)
    expect(titles(root)).toHaveLength(5)
  })
})

Deno.test("collapsing a task leaves the other tasks' state alone", async () => {
  await mount(tree(), async ({ root, act }) => {
    // Collapse "Buy paint" (it has the one grandchild); "Paint the room" stays open.
    const expander = (uid: string) =>
      must<HTMLButtonElement>(root, `[data-task-uid="${uid}"] [data-e2e="task-expand"]`)
    await act(() => expander(`c1`).click())
    expect(titles(root)).toEqual([`Paint the room`, `Buy paint`, `Tape the edges`, `Fix the door`])
    // Folding the parent away and back must not forget that "Buy paint" is folded.
    await act(() => expander(`p`).click())
    expect(titles(root)).toEqual([`Paint the room`, `Fix the door`])
    await act(() => expander(`p`).click())
    expect(titles(root)).toEqual([`Paint the room`, `Buy paint`, `Tape the edges`, `Fix the door`])
  })
})

type Reorder = [string, string[], number]
const reorderTree = (calls: Reorder[]) => (
  <TaskTree
    label="Tasks"
    nodes={buildTree(TASKS, `UTC`)}
    zone="UTC"
    now={NOW}
    onComplete={() => {}}
    onOpen={() => {}}
    onReorder={(task, siblings, to) => calls.push([task.uid, siblings.map((s) => s.uid), to])}
  />
)

Deno.test("without onReorder the rows have no drag handle", async () => {
  await mount(tree(), async ({ root }) => {
    expect(root.querySelectorAll(`[data-sortable-handle]`)).toHaveLength(0)
  })
})

Deno.test("with onReorder every row has a handle named after its task, subtasks included", async () => {
  await mount(reorderTree([]), async ({ root }) => {
    const names = [...root.querySelectorAll(`[data-sortable-handle]`)].map((handle) =>
      handle.getAttribute(`aria-label`)
    )
    expect(names).toEqual([
      `Reorder Paint the room`,
      `Reorder Buy paint`,
      `Reorder Check the shade`,
      `Reorder Tape the edges`,
      `Reorder Fix the door`,
    ])
    expect(titles(root)).toHaveLength(5)
  })
})

async function pressKeys(
  { act, window }: { act: (action: () => void) => Promise<void>; window: { KeyboardEvent: never } },
  handle: Element,
  keys: string[],
) {
  for (const key of keys) {
    await act(() => {
      handle.dispatchEvent(
        new (window.KeyboardEvent as typeof KeyboardEvent)(`keydown`, { key, bubbles: true }),
      )
    })
  }
}

Deno.test("moving a top-level task with the keyboard reports it among the top-level tasks", async () => {
  const calls: Reorder[] = []
  await mount(reorderTree(calls), async (m) => {
    const handle = must(m.root, `[data-task-uid="o"]`).closest(`li`)!.querySelector(
      `[data-sortable-handle]`,
    )!
    await pressKeys(m as never, handle, [` `, `ArrowUp`, ` `])
    expect(calls).toEqual([[`o`, [`p`, `o`], 0]])
  })
})

Deno.test("moving a subtask reports only its siblings, never the parent's level", async () => {
  const calls: Reorder[] = []
  await mount(reorderTree(calls), async (m) => {
    const handle = must(m.root, `[data-task-uid="c2"]`).closest(`li`)!.querySelector(
      `[data-sortable-handle]`,
    )!
    await pressKeys(m as never, handle, [` `, `ArrowUp`, ` `])
    expect(calls).toEqual([[`c2`, [`c1`, `c2`], 0]])
  })
})

Deno.test("a collapsed task hides its subtasks' handles too", async () => {
  const calls: Reorder[] = []
  await mount(reorderTree(calls), async ({ root, act }) => {
    await act(() => must<HTMLButtonElement>(root, `[data-e2e="task-expand"]`).click())
    expect(root.querySelectorAll(`[data-sortable-handle]`)).toHaveLength(2)
  })
})

Deno.test("a keyboard drag into a collapsed task opens it and can go on to its subtasks", async () => {
  const moves: [string, string | undefined][] = []
  await mount(
    <TaskTree
      label="Tasks"
      nodes={buildTree(TASKS, `UTC`)}
      zone="UTC"
      now={NOW}
      collapsed={new Set([`p`])}
      onComplete={() => {}}
      onOpen={() => {}}
      onReorder={() => {}}
      onMoveUnder={(task, parent) => moves.push([task.uid, parent?.uid])}
    />,
    async (m) => {
      const handle = must(m.root, `[data-task-uid="o"] [data-sortable-handle]`)
      await pressKeys(m as never, handle, [` `, `ArrowRight`, `ArrowRight`, ` `])
      expect(moves).toEqual([[`o`, `c2`]])
      expect(titles(m.root)).toContain(`Tape the edges`)
    },
  )
})

Deno.test("a pointer drag aims at where rows settle, not where they are drawn mid-slide", async () => {
  const ROW = 40
  const LIST_TOP = 100
  const moves: [string, string[], number][] = []
  /** How far each row is still drawn from its place, as during the slide animation. */
  const sliding = new Map<string, number>()
  const frames = { request: globalThis.requestAnimationFrame }
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  try {
    await mount(
      <TaskTree
        label="Tasks"
        nodes={buildTree(
          [`a`, `b`, `c`].map((uid, i) => makeTask(uid, uid, { sortOrder: i })),
          `UTC`,
        )}
        zone="UTC"
        now={NOW}
        onComplete={() => {}}
        onOpen={() => {}}
        onReorder={(task, siblings, to) => moves.push([task.uid, siblings.map((s) => s.uid), to])}
      />,
      async ({ root, window, act }) => {
        // happy-dom lays nothing out: rows are stacked ROW apart in document order.
        const place = (el: HTMLElement) => [...el.parentElement!.children].indexOf(el) * ROW
        Object.defineProperties(window.HTMLElement.prototype, {
          offsetTop: {
            configurable: true,
            get(this: HTMLElement) {
              return this.dataset.taskUid ? place(this) : 0
            },
          },
          offsetHeight: { configurable: true, get: () => ROW },
          getBoundingClientRect: {
            configurable: true,
            value(this: HTMLElement) {
              const uid = this.dataset.taskUid
              const top = LIST_TOP + (uid ? place(this) + (sliding.get(uid) ?? 0) : 0)
              return { top, bottom: top + ROW, height: ROW }
            },
          },
        })
        const pointer = (type: string, clientY: number) =>
          act(() => globalThis.dispatchEvent(Object.assign(new Event(type), { clientY })))
        const handle = must(root, `[data-task-uid="a"] [data-sortable-handle]`)
        await act(() => {
          handle.dispatchEvent(
            new window.PointerEvent(`pointerdown`, { button: 0, bubbles: true }) as never,
          )
        })
        // b is still on its way up, which leaves nothing drawn between it and c.
        sliding.set(`b`, -23)
        await pointer(`pointermove`, LIST_TOP + ROW + 30)
        await pointer(`pointerup`, LIST_TOP + ROW + 30)
        expect(moves).toEqual([[`a`, [`a`, `b`, `c`], 1]])
      },
    )
  } finally {
    Object.assign(globalThis, { requestAnimationFrame: frames.request })
  }
})
