// Readable names for tool rows, so a nested sub-agent step never shows `tool-mcp__server__tool`.

import { createContext, useContext } from "react"

export type ToolNames = Readonly<Record<string, string>>

/** Name map for tool rows, keyed by part type, `server__tool` or bare tool name. Set by AgentChat's `toolNames` prop. */
export const ToolNamesContext = createContext<ToolNames>({})

export function useToolNames(): ToolNames {
  return useContext(ToolNamesContext)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function humanise(raw: string): string {
  const words = raw.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : raw
}

/** `tool-mcp__srv__do_it` -> server `srv`, tool `do_it`; other `tool-X` -> tool `X`. */
export function splitToolType(partType: string): { server: string | undefined; tool: string } {
  const bare = partType.startsWith("tool-") ? partType.slice(5) : partType
  if (bare.startsWith("mcp__")) {
    const rest = bare.slice(5)
    const sep = rest.indexOf("__")
    if (sep !== -1) return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) }
  }
  return { server: undefined, tool: bare }
}

function titleFromInput(part: unknown): string | undefined {
  if (!isRecord(part) || !isRecord(part["input"])) return undefined
  const title = part["input"]["title"]
  return typeof title === "string" && title.trim() ? title.trim() : undefined
}

/** Name map first (most specific key first), then the part's own `input.title`, then a humanised tool name. */
export function toolLabel(part: unknown, names: ToolNames = {}): string {
  const type = isRecord(part) && typeof part["type"] === "string" ? part["type"] : "tool"
  const { server, tool } = splitToolType(type)
  const keys = server ? [type, `${server}__${tool}`, tool] : [type, tool]
  const hit = keys.find((key) => Object.hasOwn(names, key))
  const mapped = hit === undefined ? undefined : names[hit]
  if (mapped) return mapped
  return titleFromInput(part) ?? humanise(tool)
}

/** Custom renderer lookup that works for any server: `server__tool` first, then the bare tool name. */
export function pickToolRenderer<T>(renderers: Readonly<Record<string, T>> | undefined, server: string, tool: string): T | undefined {
  if (!renderers) return undefined
  // hasOwn: a tool named "constructor" or "toString" must not pick up Object.prototype members.
  const key = [`${server}__${tool}`, tool].find((k) => Object.hasOwn(renderers, k))
  return key === undefined ? undefined : renderers[key]
}

/** Title for a nested sub-agent step: a configured name wins over the registry's own title. */
export function nestedToolTitle(part: { type: string }, names: ToolNames, registryTitle: () => string): string {
  return Object.hasOwn(names, part.type) ? toolLabel(part, names) : registryTitle()
}
