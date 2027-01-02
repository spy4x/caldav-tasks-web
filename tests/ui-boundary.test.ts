import { expect, test } from "vitest"
import { fileURLToPath } from "node:url"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { type BoundaryOptions, boundaryPlugin } from "@spy4x/preact-system/boundary"
import { guardFiles } from "@spy4x/preact-theme/spacing-runner"
import { checkModule } from "./check-module.ts"

// preact-components' runner needs a lint host of its own runtime, so the same two tests are here.

const ROOT = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "")

// No `@web/` or `@server/` alias exists today; the rule refuses both all the same.
const BOUNDARY: BoundaryOptions = { appAliases: ["@web/", "@server/"], appDirectories: ["apps"] }
const plugin = boundaryPlugin(BOUNDARY)

test("no module in libs/ui imports a store, router or app code or touches fetch or a page global", async () => {
  const files = await guardFiles({
    root: ROOT,
    directories: ["libs/ui"],
    extensions: [".ts", ".tsx"],
    skipDirectories: ["node_modules", "dist"],
    requiredFiles: ["libs/ui/frame.tsx"],
    fs: runtimeFileSystem,
  })
  const found: string[] = []
  for (const file of files) {
    const filename = `${ROOT}/${file}`
    const source = await runtimeFileSystem.readText(filename) ?? ""
    found.push(...checkModule(plugin, filename, source).map((message) => `${file}: ${message}`))
  }
  expect(found, "libs/ui takes these through props; see libs/ui/frame.tsx").toEqual([])
})

test("the boundary refuses app imports from libs/ui and allows the listed ones", () => {
  const violations = (specifier: string) =>
    checkModule(
      plugin,
      `${ROOT}/libs/ui/screen.tsx`,
      `import { x } from "${specifier}"\nexport const y = x`,
    )
  for (const refused of ["@web/x.ts", "@server/x.ts", "../../apps/web/src/state/auth.ts"]) {
    expect(violations(refused), `"${refused}" should be refused`).not.toEqual([])
  }
  expect(violations("./due-label.ts")).toEqual([])
})
