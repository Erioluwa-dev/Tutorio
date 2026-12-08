import React, { memo, useState, useEffect, useRef } from "react"
import { Check, ChevronRight, Loader2, Pause } from "lucide-react"
import { toolRegistry } from "./tool-registry"
import { GenericTool } from "./generic-tool"
import { TextShimmer } from "../components/text-shimmer"
import { getToolStatus } from "../utils/format-tool"
import { cn } from "../utils/cn"
import { useThemeConfig } from "../theme-config"
import { TOOL_ROW_STYLES } from "../types/tool-styles"
import { ErrorBadge } from "../tutorio/error-badge"
import { nestedToolTitle, toolLabel, useToolNames, type ToolNames } from "../tutorio/tool-label"

interface TaskToolProps {
  part: any
  nestedTools?: any[]
  chatStatus?: string
  /** Starts with the nested rows open (used by tests and static renders). */
  defaultExpanded?: boolean
  /** Name map for nested rows; falls back to the one set on AgentChat. */
  toolNames?: ToolNames
}

/** Words and icon for a nested row's state. A failed row already carries the ErrorBadge, so it gets no second marker. */
function StateMarker({ state }: { state: "running" | "paused" | "done" }) {
  const Icon = state === "running" ? Loader2 : state === "paused" ? Pause : Check
  const label = state === "running" ? "Running" : state === "paused" ? "Paused" : "Done"
  return (
    <span className="an-tool-state" data-an-state={state}>
      <Icon size={12} aria-hidden="true" className={state === "running" ? "an-spin" : undefined} />
      {label}
    </span>
  )
}

const MAX_VISIBLE_TOOLS = 5
const TOOL_HEIGHT_PX = 24

function formatElapsedTime(ms: number): string {
  if (ms < 1000) return ""
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  if (remainingSeconds === 0) return `${minutes}m`
  return `${minutes}m ${remainingSeconds}s`
}

export const TaskTool = memo(function TaskTool({ part, nestedTools = [], chatStatus, defaultExpanded = false, toolNames }: TaskToolProps) {
  const contextNames = useToolNames()
  const names = toolNames ?? contextNames
  const config = useThemeConfig()
  const toolSize = config.toolCallStyle === "compact" ? "compact" : "normal"
  const s = TOOL_ROW_STYLES[toolSize]
  const { isPending, isInterrupted, isError } = getToolStatus(part, chatStatus)
  // A caller that lists a whole run (the Dev Mode trace) sets input.keepOpen so the steps stay on screen, finished or not.
  const keepOpen = part.input?.keepOpen === true
  // The chat has no paused status of its own (input-available reads as running), so the caller marks it in the input.
  const isPaused = part.input?.paused === true && !isError
  const [isExpanded, setIsExpanded] = useState(defaultExpanded || keepOpen)
  const scrollRef = useRef<HTMLDivElement>(null)
  const wasStreamingRef = useRef(isPending)
  const description = part.input?.description || ""
  const [elapsedMs, setElapsedMs] = useState(0)
  const startedAt =
    (part.callProviderMetadata?.custom?.startedAt as number | undefined) ??
    (part.startedAt as number | undefined)
  const hasNestedTools = nestedTools.length > 0
  const outputDuration = part.output?.totalDurationMs || part.output?.duration || part.output?.duration_ms

  useEffect(() => {
    if (wasStreamingRef.current && !isPending && !keepOpen) {
      setIsExpanded(false)
    }
    wasStreamingRef.current = isPending
  }, [isPending, keepOpen])

  useEffect(() => {
    if (isPending && isExpanded && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [nestedTools.length, isPending, isExpanded])

  useEffect(() => {
    if (isPending && startedAt) {
      setElapsedMs(Date.now() - startedAt)
      const interval = setInterval(() => {
        setElapsedMs(Date.now() - startedAt)
      }, 1000)
      return () => clearInterval(interval)
    }
  }, [isPending, startedAt])

  const getSubtitle = () => {
    if (isPending && hasNestedTools) {
      const lastTool = nestedTools[nestedTools.length - 1]
      const meta = lastTool ? toolRegistry[lastTool.type] : null
      if (meta) {
        const title = meta.title(lastTool)
        const subtitle = meta.subtitle?.(lastTool)
        return subtitle ? `${title} ${subtitle}` : title
      }
    }

    if (description) {
      return description.length > 60 ? description.slice(0, 57) + "..." : description
    }
    return ""
  }

  const subtitle = getSubtitle()
  const elapsedTimeDisplay = formatElapsedTime(!isPending && outputDuration ? outputDuration : elapsedMs)

  if (isInterrupted && !part.output) {
    return (
      <div className={cn("an-tool-task group flex items-center rounded-md w-fit select-none", s.container)}>
        <div className={cn("flex items-center gap-1.5 min-w-0", s.text, s.textColor)}>
          <span className="font-medium whitespace-nowrap shrink-0">Subagent interrupted</span>
        </div>
      </div>
    )
  }

  return (
    <div className="an-tool-task">
      <div
        onClick={hasNestedTools ? () => setIsExpanded(!isExpanded) : undefined}
        className={cn("group flex max-w-full items-center rounded-md select-none", s.container, hasNestedTools && "cursor-pointer")}
      >
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <div className={cn("flex max-w-full items-center gap-1.5 min-w-0", s.text, s.textColor)}>
            {isPaused ? (
              <span className="font-medium whitespace-nowrap shrink-0">Paused Subagent</span>
            ) : isPending ? (
              <TextShimmer
                as="span"
                duration={1.2}
                className={cn(s.shimmerClass, "font-medium whitespace-nowrap shrink-0")}
              >
                Running Subagent
              </TextShimmer>
            ) : (
              <span className="font-medium whitespace-nowrap shrink-0">{isError ? "Subagent" : "Completed Subagent"}</span>
            )}
            {isError && !isPending && <ErrorBadge />}
            {subtitle && (
              <span className="min-w-0 flex-1 truncate font-normal" style={{ color: "color-mix(in srgb, var(--an-foreground-muted) 60%, transparent)" }}>
                {subtitle}
              </span>
            )}
            {elapsedTimeDisplay && (
              <span className="font-normal tabular-nums shrink-0" style={{ color: "color-mix(in srgb, var(--an-foreground-muted) 60%, transparent)" }}>
                {elapsedTimeDisplay}
              </span>
            )}
            {hasNestedTools && (
              <ChevronRight
                className={cn(
                  toolSize === "compact" ? "w-3.5 h-3.5" : "w-4 h-4",
                  "text-muted-foreground transition-transform duration-200 ease-out shrink-0",
                  isExpanded && "rotate-90",
                  !isExpanded && "opacity-0 group-hover:opacity-100",
                )}
              />
            )}
          </div>
        </div>
      </div>

      {hasNestedTools && isExpanded && (
        <div className="relative">
          {isPending && nestedTools.length > MAX_VISIBLE_TOOLS && (
            <div className="absolute inset-x-0 top-0 h-8 z-10 pointer-events-none" style={{ background: "linear-gradient(to bottom, var(--an-background), transparent)" }} />
          )}
          <div
            ref={scrollRef}
            className={cn("space-y-0", isPending && nestedTools.length > MAX_VISIBLE_TOOLS && "overflow-y-auto")}
            style={isPending && nestedTools.length > MAX_VISIBLE_TOOLS ? { maxHeight: `${MAX_VISIBLE_TOOLS * TOOL_HEIGHT_PX}px` } : undefined}
          >
            {nestedTools.map((nestedPart, idx) => {
              const nestedMeta = toolRegistry[nestedPart.type]
              if (!nestedMeta) {
                return (
                  <div key={idx} className={cn("group flex items-center rounded-md w-fit select-none", s.container)}>
                    <div className={cn("flex items-center gap-1.5 min-w-0", s.text, s.textColor)}>
                      <span className="font-medium whitespace-nowrap shrink-0">{toolLabel(nestedPart, names)}</span>
                      {getToolStatus(nestedPart, chatStatus).isError ? <ErrorBadge /> : <StateMarker state={nestedPart.input?.state === "paused" ? "paused" : getToolStatus(nestedPart, chatStatus).isPending ? "running" : "done"} />}
                    </div>
                  </div>
                )
              }
              const { isPending: nestedIsPending, isError: nestedIsError } = getToolStatus(nestedPart, chatStatus)
              const nestedPaused = nestedPart.input?.state === "paused" && !nestedIsError
              const nestedState = nestedPaused ? "paused" : nestedIsPending ? "running" : "done"
              return (
                <div key={idx} className="flex items-center gap-2">
                  <GenericTool icon={nestedMeta.icon} title={nestedToolTitle(nestedPart, names, () => nestedMeta.title(nestedPart))} subtitle={nestedMeta.subtitle?.(nestedPart)} isPending={nestedIsPending && !nestedPaused} isError={nestedIsError} size={toolSize} />
                  {nestedIsError ? null : <StateMarker state={nestedState} />}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
})
