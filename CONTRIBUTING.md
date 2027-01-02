# Contributing

Issues are welcome; talk before a pull request. For security findings, follow
[SECURITY.md](SECURITY.md) instead of opening a public issue.

## Development

```bash
bun install --frozen-lockfile  # exact dependency versions from bun.lock
bun run check          # lint, format, type check, tests; run before every push
bun run build          # builds apps/web into apps/web/dist
bun run radicale:up    # Radicale for development and e2e
bun run e2e            # Playwright against the built app and Radicale
```

CI runs the same `check`, then the build and the e2e tests. On a pull request it also builds the
container image, without pushing it (`.woodpecker/ci.yml`).

## Layout

| Path          | What it holds                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| `apps/server` | Hono server: `/health`, `/api`, the built web app                                                         |
| `apps/web`    | Preact web app (Vite)                                                                                     |
| `libs/api`    | The JSON contract between server and web app                                                              |
| `libs/tasks`  | The app's task identity, wording and test fixtures                                                        |
| `libs/ui`     | Screens: props in, callbacks out, no app imports                                                          |
| `e2e`         | Playwright tests; fixtures seed Radicale                                                                  |
| `tests`       | Guard tests over the UI rules                                                                             |
| `infra`       | Radicale for development and e2e (`compose.dev.yml`); the password-hash and push-key scripts (`scripts/`) |
