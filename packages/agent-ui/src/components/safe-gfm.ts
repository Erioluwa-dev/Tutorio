import remarkGfm from "remark-gfm"

// macOS 12's WKWebView (Safari 15) has no regex lookbehind until Safari 16.4, and GFM's autolink transform builds four
// lookbehind regexes the first time it runs. The SyntaxError unmounted the whole chat pane on the first agent reply.

/** Whether this engine compiles regex lookbehind. Not cached: it costs one tiny regex, and tests swap RegExp. */
export function supportsLookbehind(): boolean {
  try {
    return new RegExp("(?<!a)b").test("b")
  } catch {
    return false
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

/**
 * Empties the transforms of GFM's autolink-literal extension: the pass that turns bare URLs and emails in text into
 * links and the only part of GFM that uses lookbehind. Tables, strikethrough, task lists, footnotes and `<https://...>`
 * autolinks are parsed elsewhere and keep working. Returns false when the extension is not where it is expected.
 */
export function dropAutolinkTransform(fromMarkdownExtensions: unknown): boolean {
  if (!Array.isArray(fromMarkdownExtensions)) return false
  let found = false
  for (const extension of fromMarkdownExtensions.flat(Infinity) as unknown[]) {
    if (isRecord(extension) && isRecord(extension.enter) && "literalAutolink" in extension.enter && Array.isArray(extension.transforms)) {
      extension.transforms = []
      found = true
    }
  }
  return found
}

type GfmProcessor = ThisParameterType<typeof remarkGfm>
const GFM_LISTS = ["micromarkExtensions", "fromMarkdownExtensions", "toMarkdownExtensions"] as const

/** unified's processor.data(), read without its types (agent-ui does not depend on unified directly). */
function processorData(processor: unknown): Record<string, unknown> | null {
  if ((typeof processor !== "object" && typeof processor !== "function") || processor === null) return null
  const read: unknown = Reflect.get(processor, "data")
  if (typeof read !== "function") return null
  const data: unknown = Reflect.apply(read, processor, [])
  return isRecord(data) ? data : null
}

/**
 * remark-gfm where the engine allows it; otherwise GFM without the autolink transform, and if a remark-gfm upgrade
 * moved that transform, no GFM at all: plain markdown is better than a blank pane.
 */
export function remarkGfmSafe(this: GfmProcessor): undefined {
  if (supportsLookbehind()) {
    remarkGfm.call(this)
    return undefined
  }
  const data = processorData(this)
  if (data === null) return undefined
  const lengthOf = (list: unknown) => (Array.isArray(list) ? list.length : 0)
  const before = GFM_LISTS.map((key) => lengthOf(data[key]))
  remarkGfm.call(this)
  if (dropAutolinkTransform(data.fromMarkdownExtensions)) return undefined
  GFM_LISTS.forEach((key, i) => {
    const list = data[key]
    if (Array.isArray(list)) list.splice(before[i] ?? 0)
  })
  return undefined
}
