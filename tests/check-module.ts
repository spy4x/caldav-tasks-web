import { parseAst } from "vite"
import type { boundaryPlugin } from "@spy4x/preact-system/boundary"

/** The messages an ESLint-shaped lint plugin reports for one module, run over Vite's parser. */
export function checkModule(
  plugin: ReturnType<typeof boundaryPlugin>,
  filename: string,
  source: string,
): string[] {
  const messages: string[] = []
  const visitors = Object.values(plugin.rules).map((rule) =>
    rule.create({ filename, report: ({ message }) => messages.push(message) })
  )
  const walk = (value: unknown, parent: unknown) => {
    if (Array.isArray(value)) return value.forEach((item) => walk(item, parent))
    if (typeof value !== "object" || value === null || !("type" in value)) return
    const node = Object.assign(value as Record<string, unknown> & { type: string }, {
      parent,
      range: [value["start" as keyof typeof value], value["end" as keyof typeof value]] as unknown,
    }) as unknown as Parameters<(typeof visitors)[number][string]>[0]
    for (const visitor of visitors) visitor[node.type]?.(node)
    for (const [key, child] of Object.entries(value)) {
      if (key !== "parent") walk(child, node)
    }
  }
  walk(parseAst(source, { lang: filename.endsWith(".tsx") ? "tsx" : "ts" }), null)
  return messages
}
