import { afterEach, describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import remarkGfm from "remark-gfm"
import { StreamingMarkdown } from "./streaming-markdown"
import { dropAutolinkTransform, remarkGfmSafe, supportsLookbehind } from "./safe-gfm"
import { installLegacyWebKitPolyfills } from "../legacy-webkit"

// Safari before 16.4: `new RegExp` refuses lookbehind. (Regex literals can't be intercepted here; the built bundles
// carry GFM's lookbehind as `new RegExp(...)`, which preview/journey.mjs checks on the real bundle.)
const NativeRegExp = globalThis.RegExp
function emulateOldWebKit() {
  const refuse = (pattern: unknown) => {
    if (/\(\?<[!=]/.test(pattern instanceof NativeRegExp ? pattern.source : String(pattern))) {
      throw new SyntaxError("Invalid regular expression: invalid group specifier name")
    }
  }
  globalThis.RegExp = new Proxy(NativeRegExp, {
    construct(target, args: unknown[]) { refuse(args[0]); return Reflect.construct(target, args) as object },
    apply(target, self, args: unknown[]) { refuse(args[0]); return Reflect.apply(target, self, args) as unknown },
  })
}
afterEach(() => { globalThis.RegExp = NativeRegExp })

/** Runs a remark plugin against a bare processor's data, as unified would. */
function pluginData(plugin: typeof remarkGfm): Record<string, unknown[]> {
  const data: Record<string, unknown[]> = {}
  const processor = { data: () => data } as unknown as ThisParameterType<typeof remarkGfm>
  plugin.call(processor)
  return data
}

const autolinkTransforms = (data: Record<string, unknown[]>) =>
  (data.fromMarkdownExtensions ?? []).flat(Infinity).flatMap((e) => {
    const ext = e as { enter?: Record<string, unknown>; transforms?: unknown[] }
    return ext.enter && "literalAutolink" in ext.enter ? [ext.transforms?.length ?? 0] : []
  })

const TEXT = "See https://example.com.\n\n| Measure | Value |\n|---|---|\n| Mean | 10.4 |\n\n~~old~~"

describe("GFM on an engine without regex lookbehind", () => {
  test("detection follows the engine", () => {
    expect(supportsLookbehind()).toBe(true)
    emulateOldWebKit()
    expect(supportsLookbehind()).toBe(false)
  })
  test("a current engine keeps remark-gfm whole", () => {
    expect(autolinkTransforms(pluginData(remarkGfmSafe))).toEqual([1])
  })
  test("an old engine keeps GFM but drops the autolink transform that builds the lookbehind regexes", () => {
    emulateOldWebKit()
    const data = pluginData(remarkGfmSafe)
    expect(autolinkTransforms(data)).toEqual([0])
    expect(data.micromarkExtensions?.length).toBe(1)
  })
  test("if an upgrade moved the transform, GFM is left out rather than risk the throw", () => {
    expect(dropAutolinkTransform([[{ enter: {}, transforms: [() => undefined] }]])).toBe(false)
    expect(dropAutolinkTransform("nope")).toBe(false)
  })
  test("markdown still renders tables and strikethrough on an old engine", () => {
    emulateOldWebKit()
    const html = renderToStaticMarkup(<StreamingMarkdown content={TEXT} />)
    expect(html).toContain("<table")
    expect(html).toContain("<del>old</del>")
    expect(html).toContain("example.com")
  })
  test("a current engine still links a bare URL", () => {
    expect(renderToStaticMarkup(<StreamingMarkdown content={TEXT} />)).toContain('href="https://example.com"')
  })
})

describe("legacy WebKit polyfills", () => {
  test("install only what is missing, and behave like the built-ins", () => {
    const at = Object.getOwnPropertyDescriptor(Array.prototype, "at")
    const sat = Object.getOwnPropertyDescriptor(String.prototype, "at")
    const hasOwn = Object.getOwnPropertyDescriptor(Object, "hasOwn")
    try {
      expect(installLegacyWebKitPolyfills()).toEqual([])
      Reflect.deleteProperty(Array.prototype, "at")
      Reflect.deleteProperty(String.prototype, "at")
      Reflect.deleteProperty(Object, "hasOwn")
      expect(installLegacyWebKitPolyfills()).toEqual(["Array.prototype.at", "String.prototype.at", "Object.hasOwn"])
      expect([1, 2, 3].at(-1)).toBe(3)
      expect([1, 2, 3].at(0)).toBe(1)
      expect([1, 2, 3].at(3)).toBeUndefined()
      expect([].at(-1)).toBeUndefined()
      expect("abc".at(-1)).toBe("c")
      expect(Object.hasOwn({ a: 1 }, "a")).toBe(true)
      expect(Object.hasOwn({ a: 1 }, "toString")).toBe(false)
      expect(Object.keys([1, 2])).toEqual(["0", "1"])
    } finally {
      if (at) Object.defineProperty(Array.prototype, "at", at)
      if (sat) Object.defineProperty(String.prototype, "at", sat)
      if (hasOwn) Object.defineProperty(Object, "hasOwn", hasOwn)
    }
  })
})
