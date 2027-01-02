import { exitProcess, processArgs } from "@spy4x/platform/server/process"
import { serve } from "@spy4x/platform/server/serve"
import { shutdownSignal, type ShutdownSignalError } from "@spy4x/platform/server/shutdown-signal"
import { createApp } from "./app.ts"
import { ConfigError, describeConfigError, readConfig, readPushConfig } from "./config.ts"
import { createPush, type PushRuntime, PushStateError } from "./push/start.ts"

let app: Awaited<ReturnType<typeof createApp>>
let reminders: PushRuntime | null = null
try {
  const config = readConfig()
  // Reminder notifications are on only when the whole push group is set.
  const pushConfig = readPushConfig()
  if (pushConfig) {
    try {
      reminders = await createPush(config, pushConfig)
    } catch (error) {
      // A broken data folder must not take the tasks down with it: say so once and go on.
      if (!(error instanceof PushStateError)) throw error
      console.error(`push: notifications are off: ${error.message}`)
    }
  }
  app = await createApp(config, { push: reminders?.push })
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  console.error(describeConfigError(error))
  exitProcess(1)
}

reminders?.runner.start()
// The container's first process gets no default action for a signal, so each one is handled here.
const stop = shutdownSignal()
stop.addEventListener("abort", () => {
  if (reminders) {
    // Let the tick in flight save what it sent, then leave.
    void reminders.runner.stop().finally(() => exitProcess(0))
  } else {
    exitProcess((stop.reason as ShutdownSignalError).signal === "SIGINT" ? 130 : 143)
  }
})

// The one argument is the port, for tests; the image serves on 8080.
await serve((request, info) => app.fetch(request, info), {
  hostname: "0.0.0.0",
  port: Number(processArgs()[0] ?? 8080),
})
