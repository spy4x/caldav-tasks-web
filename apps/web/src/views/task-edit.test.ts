/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { IcalDateKind } from "@spy4x/time/ical"
import { type AlarmInput, AlarmRelated, AlarmTriggerKind } from "@spy4x/time/ical-tasks"
import { editTask } from "@spy4x/time/ical-tasks-edit"
import { RepeatFrom, type Task } from "@spy4x/time/ical-tasks-model"
import { fixtureTask, LIST_HREF, vtodo } from "@tasks/fixtures/tasksorg.ts"
import type { TaskDraft } from "@ui/task-editor-screen.tsx"
import { draftToEdit } from "./task-edit.ts"

const task = fixtureTask(vtodo([
  `UID:1`,
  `SUMMARY:Call Ana`,
  `DUE:20261012T090000`,
  `PRIORITY:5`,
  `CATEGORIES:home`,
]))

function draft(over: Partial<TaskDraft> = {}): TaskDraft {
  return {
    title: task.title,
    notes: task.notes,
    due: task.due ?? null,
    start: task.start ?? null,
    priority: task.priority,
    listHref: task.listHref,
    tags: task.tags,
    repeatRule: task.repeatRule ?? null,
    repeatFrom: task.repeatFrom ?? RepeatFrom.DueDate,
    reminders: task.reminders.map((item) => ({ trigger: item.alarm })),
    ...over,
  }
}

Deno.test(`a form nobody changed produces an empty edit, so a floating time stays floating`, () => {
  expect(task.due?.kind).toBe(IcalDateKind.Floating)
  expect(draftToEdit(task, draft())).toEqual({})
})

Deno.test(`only the fields the person changed go into the edit`, () => {
  const edit = draftToEdit(
    task,
    draft({
      title: `Call Ana back`,
      tags: [`home`, `phone`],
      due: null,
      listHref: `${LIST_HREF}x/`,
    }),
  )
  expect(edit).toEqual({
    title: `Call Ana back`,
    tags: [`home`, `phone`],
    due: null,
    listHref: `${LIST_HREF}x/`,
  })
})

Deno.test(`a new time on a Berlin task is written with its TZID, and its VTIMEZONE stays`, () => {
  const berlinZone = [
    `BEGIN:VTIMEZONE`,
    `TZID:Europe/Berlin`,
    `BEGIN:DAYLIGHT`,
    `TZOFFSETFROM:+0100`,
    `TZOFFSETTO:+0200`,
    `DTSTART:19700329T020000`,
    `RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU`,
    `END:DAYLIGHT`,
    `BEGIN:STANDARD`,
    `TZOFFSETFROM:+0200`,
    `TZOFFSETTO:+0100`,
    `DTSTART:19701025T030000`,
    `RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU`,
    `END:STANDARD`,
    `END:VTIMEZONE`,
  ]
  const berlin = fixtureTask(vtodo([
    `UID:2`,
    `SUMMARY:Call Ben`,
    `DUE;TZID=Europe/Berlin:20261020T180000`,
  ], berlinZone))
  // What the editor saves when 22:00 is typed in Bangkok (see task-editor-screen.test.tsx).
  const due = {
    kind: IcalDateKind.Zoned,
    date: `2026-10-20`,
    time: `17:00:00`,
    tzid: `Europe/Berlin`,
  }
  const result = editTask(
    berlin,
    draftToEdit(berlin, { ...draft(), due, title: berlin.title, notes: berlin.notes }),
    new Date(`2026-10-18T00:00:00Z`),
  )
  if (!result.success) throw new Error(result.error)
  expect(result.output.ics).toContain(`DUE;TZID=Europe/Berlin:20261020T170000`)
  expect(result.output.ics).toContain(berlinZone.join(`\r\n`))
})

Deno.test(`a changed time of day is sent as the new value`, () => {
  const due = { kind: IcalDateKind.Floating, date: `2026-10-12`, time: `10:30:00` }
  expect(draftToEdit(task, draft({ due }))).toEqual({ due })
})

const repeating = fixtureTask(vtodo([
  `UID:2`,
  `SUMMARY:Water the ferns`,
  `DUE:20261012T090000`,
  `RRULE:FREQ=WEEKLY;INTERVAL=1`,
]))

Deno.test(`a repeat rule and reminders the person left alone are left out of the edit`, () => {
  const same = {
    title: repeating.title,
    notes: repeating.notes,
    due: repeating.due ?? null,
    start: null,
    priority: repeating.priority,
    listHref: repeating.listHref,
    tags: repeating.tags,
    repeatRule: repeating.repeatRule ?? null,
    repeatFrom: repeating.repeatFrom ?? RepeatFrom.DueDate,
    reminders: repeating.reminders.map((item) => ({ trigger: item.alarm })),
  }
  expect(repeating.reminders).toHaveLength(1)
  expect(draftToEdit(repeating, same)).toEqual({})
})

Deno.test(`a changed or cleared repeat rule goes into the edit; null clears it`, () => {
  const rule = `FREQ=DAILY;INTERVAL=3`
  expect(draftToEdit(task, draft({ repeatRule: rule }))).toEqual({ repeatRule: rule })
  expect(draftToEdit(repeating, { ...base(repeating), repeatRule: null })).toEqual({
    repeatRule: null,
  })
})

Deno.test(`a changed choice of what the next date is counted from goes into the edit, and an unchanged one is left out`, () => {
  const fromCompletion: Task = { ...repeating, repeatFrom: RepeatFrom.Completion }
  expect(draftToEdit(repeating, { ...base(repeating), repeatFrom: RepeatFrom.Completion }))
    .toEqual({ repeatFrom: RepeatFrom.Completion })
  expect(draftToEdit(fromCompletion, base(fromCompletion))).toEqual({})
  expect(draftToEdit(fromCompletion, { ...base(fromCompletion), repeatFrom: RepeatFrom.DueDate }))
    .toEqual({ repeatFrom: RepeatFrom.DueDate })
})

Deno.test(`added, removed or cleared reminders go into the edit as the whole list`, () => {
  const added: AlarmInput[] = [
    ...repeating.reminders.map((item) => ({ trigger: item.alarm })),
    {
      trigger: { kind: AlarmTriggerKind.Relative, duration: `-PT1H`, related: AlarmRelated.End },
    },
  ]
  expect(draftToEdit(repeating, { ...base(repeating), reminders: added })).toEqual({
    reminders: added,
  })
  expect(draftToEdit(repeating, { ...base(repeating), reminders: [] })).toEqual({ reminders: [] })
})

/** The form for `from` with nothing changed. */
function base(from: Task): TaskDraft {
  return {
    title: from.title,
    notes: from.notes,
    due: from.due ?? null,
    start: from.start ?? null,
    priority: from.priority,
    listHref: from.listHref,
    tags: from.tags,
    repeatRule: from.repeatRule ?? null,
    repeatFrom: from.repeatFrom ?? RepeatFrom.DueDate,
    reminders: from.reminders.map((item) => ({ trigger: item.alarm })),
  }
}
