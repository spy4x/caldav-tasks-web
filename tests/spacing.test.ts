import { test } from "vitest"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { registerSpacingTests } from "@spy4x/preact-theme/spacing-runner"

registerSpacingTests({
  test,
  fs: runtimeFileSystem,
  root: new URL("../", import.meta.url),
  directories: ["apps", "libs"],
  skipDirectories: ["node_modules", "dist", "build", ".vite"],
  requiredFiles: ["apps/web/src/app.tsx"],
})
