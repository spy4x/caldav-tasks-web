# One image: Vite builds the SPA, Bun runs the bundled server and serves it. Port 8080.
ARG BUN_IMAGE=oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645

FROM ${BUN_IMAGE} AS build
WORKDIR /app
# The release pipeline passes the tag; the Settings screen shows it.
ARG APP_VERSION=development
ENV APP_VERSION=${APP_VERSION}
COPY . .
RUN bun install --frozen-lockfile
RUN bun run build
# The server, its health check and the two setup commands, each one file with its dependencies in
# it, so the image needs no node_modules. The folders match the source: the server finds the SPA
# build, and the setup commands find their scripts, relative to where they are.
RUN bun build --target=bun --outdir=/out/apps/server apps/server/+main.ts apps/server/healthcheck.ts
RUN bun build --target=bun --outdir=/out/infra/scripts \
  infra/scripts/password-hash.ts infra/scripts/vapid-keys-create.ts

FROM ${BUN_IMAGE}
WORKDIR /app
# tini passes signals on and reaps children, so Ctrl-C and `docker stop` end the server and the
# setup commands, which the kernel would not do for a process that is PID 1.
RUN apk add --no-cache tini && addgroup -g 1993 app && adduser -D -u 1993 -G app app
# /data is the one folder the server writes at run time, and only with reminder notifications on
# (DATA_DIR=/data): the push subscriptions. Mount a volume there that the user the container runs
# as can write: uid and gid 1993 unless another is set, as with `docker run --user`.
# Any user may write this folder, and a new named volume takes its owner and mode from it, so
# that works for every user; a folder mounted from the host keeps its own owner.
RUN mkdir /data && chown app:app /data && chmod 1777 /data
# Nothing else is written at run time, so the files stay root's and the app runs as a non-root user.
COPY --from=build /out ./
COPY --from=build /app/apps/web/dist ./apps/web/dist
# The two setup commands, so a Docker-only install needs no clone and no toolchain:
# `docker run --rm -it -e AUTH_PEPPER <image> hash-password` and `... vapid-keys mailto:you@...`.
# Both print to the terminal and write nothing. The entrypoint runs any command on PATH.
# `deno` is there for installs whose health check still calls `deno eval`.
COPY --from=build /app/infra/image/hash-password /app/infra/image/vapid-keys /app/infra/image/deno ./infra/image/
ENV PATH=/app/infra/image:$PATH
# Messages stay plain text in a terminal too, as log collectors and scripts expect.
ENV NO_COLOR=1
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "--no-env-file", "apps/server/healthcheck.js"]
ENTRYPOINT ["/sbin/tini", "--", "docker-entrypoint.sh"]
CMD ["bun", "--no-env-file", "apps/server/+main.js"]
