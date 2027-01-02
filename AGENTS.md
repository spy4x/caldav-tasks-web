# caldav-tasks-web AGENTS.md

## Context

caldav-tasks-web is a single-user, self-hosted web companion to Tasks.org. One install serves one
person and talks to one CalDAV server (Radicale or Stalwart; `docs/compatibility.md` says what was
tested) whose address and credentials come from the environment. It is released as `v1.x.y` images
on Docker Hub (`antonshubin/caldav-tasks-web`); the README claims only what is built. Public repo: https://github.com/spy4x/caldav-tasks-web

## Architecture

- The browser (Preact SPA) talks JSON plus raw iCalendar text to a thin Hono server in one
  container; the server talks CalDAV. The browser never sees the CalDAV password.
- The relay never parses a task (only the reminder runner reads each open task's title and
  reminders, when notifications are on). The browser reads, patches and creates tasks with
  `@spy4x/time/ical` and caches `{ href, etag, ics }` in IndexedDB. Every edit patches the original
  text, so nothing Tasks.org or another client wrote is dropped.
- No server-side database. Sign-in is one owner password and a signed, expiring session cookie.
- Reminder notifications are optional (`apps/server/push/`). When configured, a runner in the
  server reads the tasks every minute, only to find reminders that came due, and pushes each to
  the owner's subscribed browsers. It never writes a task. The one file the server keeps is
  `push.json` in `DATA_DIR`: the push subscriptions and which reminders were sent (task id and
  time), no task text. It needs the whole folder writable: a change goes to a temporary file that
  is renamed over `push.json`, and at start the server writes and removes `.write-check` there.
  A data folder or file that cannot be used turns notifications off with one log line; it never
  stops the server.
- "Tasks.org semantics": a list is a CalDAV calendar, a tag is a `CATEGORIES` value, a subtask
  links to its parent with `RELATED-TO` (Tasks.org writes no `RELTYPE`), manual order is `X-APPLE-SORT-ORDER`,
  priority is 1 (high), 5 (medium), 9 (low) or 0 (none), and a repeating task is one VTODO whose
  dates move on completion.

## Layout

```
package.json          scripts and pinned dependencies. bun.lock is committed.
tsconfig.json         type check; dprint.json format; .oxlintrc.json lint
apps/server/          Hono: +main.ts (entry), config.ts, app.ts, push/ (reminders)
apps/web/             Preact SPA: index.html, vite.config.ts, src/main.tsx, src/app.tsx
libs/api/             JSON contract between server and SPA, one file per lane: `errors.ts`
                     (shared), `auth.ts`, `caldav.ts`, `push.ts` (arktype schemas and types)
libs/tasks/           what is the app's in the task logic: PRODID, wording, test fixtures (the logic is in
                     `@spy4x/time/ical-tasks-*` and `@spy4x/platform/universal/ical-tasks-view`)
libs/ui/              screens: pure, props in and callbacks out
e2e/                  Playwright; fixtures seed Radicale; server.ts starts the server with
                      throwaway push keys
tests/                guard tests: ui-boundary and spacing
infra/compose.dev.yml Radicale for development and e2e
infra/scripts/        password hash and VAPID keys, run by `bun run password:hash` / `vapid:keys`
infra/image/          `hash-password` and `vapid-keys`: the same scripts on the image's PATH, print only
.woodpecker/ci.yml    check, build, e2e on pull requests, main and tags; on pull requests also
                      image: the container build, with nothing pushed
.woodpecker/release.yml  on a v* tag on main, after ci: kaniko builds the image with no secret,
                      then crane alone pushes it to Docker Hub. The repo is untrusted: no
                      volumes, no privileged steps, no Docker socket.
```

Aliases: `@api/` is `libs/api/`, `@tasks/` is `libs/tasks/`, `@ui/` is `libs/ui/`.

## Commands

Use the script names in `package.json`; never guess one.
Bun is pinned to 1.5.0 (`.woodpecker/ci.yml`, `Dockerfile`).

| Task                                    | What it does                                                  |
| --------------------------------------- | ------------------------------------------------------------- |
| `bun run check`                         | lint, format check, type check, tests. Run before every push. |
| `bun run ts:check`                      | type check of every folder, `.tsx` included                   |
| `bun run dev`                           | server on :8080 and Vite on :5173 (needs `.env`)              |
| `bun run build`                         | builds the SPA into `apps/web/dist`                           |
| `bun run start`                         | runs the server the way the container does                    |
| `bun run radicale:up` / `radicale:down` | Radicale at :5232                                             |
| `bun run e2e`                           | builds, then Playwright on a free port against Radicale       |
| `bun run env:decrypt` / `env:encrypt`   | age64 `.env` handling; no `.env.age` is tracked               |
| `bun run password:hash`                 | prints `OWNER_PASSWORD_HASH` for a typed or piped password    |
| `bun run vapid:keys <contact>`          | writes new push keys into `.env`                              |

Under a process cap, `bun run build` passes at `TasksMax=500`
(`systemd-run --user --scope -p TasksMax=500 -p MemoryMax=8G bun run build`), since
[#140](https://github.com/spy4x/caldav-tasks-web/pull/140).

## Rules

- **Configuration:** the first seven variables in `.env.example` are required. The server exits
  naming each missing one. The five push variables are optional as a group: all empty turns
  reminder notifications off, some empty stops the start. No fallbacks, no development defaults.
  `.env.example` holds placeholders only.
- **Screens in `libs/ui` are pure.** They import no store, router, `fetch` or app code
  (`tests/ui-boundary.test.ts` enforces it). Wiring lives in `apps/web/src`.
- **Spacing** uses the scale of `@spy4x/preact-theme/spacing` (`tests/spacing.test.ts`).
- **Type checking** is `bun run ts:check`. One root `tsconfig.json` (ES2023, DOM and `bun-types`)
  serves every folder. That also lets browser code in `apps/web` and `libs/ui` name `Bun` or
  `process` without a type error.
- **Lint and format** are oxlint (type-aware, warnings are errors) and dprint. `bun run fix`
  applies what can be fixed.
- **Tests** run with `bun test` and import `test` and `expect` from `vitest`. Test files share
  workers (`--no-isolate`), so a test restores every global it replaces.
- **Shared libraries first.** Before writing a component or helper, search
  [spy4x/ts-libs](https://github.com/spy4x/ts-libs) and
  [spy4x/preact-components](https://github.com/spy4x/preact-components). If it is missing, file the issue in the library and wait for the release; do not keep a
  local copy.
- **Errors never carry a credential.** No response body, log line or error message may hold
  `CALDAV_PASSWORD` or any other secret. The push code also never logs a push endpoint, a key or a
  task's text.
