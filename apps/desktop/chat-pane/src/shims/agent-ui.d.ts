// Types for `@tutorio/agent-ui` as this island uses it. tsconfig maps the package here so strict mode does not follow the
// vendored Agent Elements sources (they are checked by packages/agent-ui's own tsconfig). Vite still bundles the real
// package. Keep in step with packages/agent-ui/src (an-agent-chat.tsx, types.ts, types/ui-message.ts).
import type { ComponentType, JSX, ReactNode } from "react"

export interface UIMessage {
  id: string
  role: "user" | "assistant" | "system"
  parts: readonly Record<string, unknown>[]
}

export interface ChatTheme {
  theme: Record<string, string>
  light: Record<string, string>
  dark: Record<string, string>
}

export const neutralTheme: ChatTheme

export type ChatStatus = "ready" | "submitted" | "streaming" | "error"

/** What AgentChat hands its InputBar slot (a subset; the rest are attachment and selector props this pane does not use). */
export interface InputBarSlotProps {
  onSend: (message: { role: "user"; content: string }) => void
  status: ChatStatus
}

/** What a custom tool renderer receives (types.ts CustomToolRendererProps). */
export interface CustomToolRendererProps {
  name: string
  input: Record<string, unknown>
  output: unknown
  status: "pending" | "streaming" | "success" | "error"
}

export interface AgentChatProps {
  messages: readonly UIMessage[]
  onSend: (message: { role: "user"; content: string }) => void
  onStop: () => void
  status: ChatStatus
  theme: ChatTheme
  colorMode?: "light" | "dark" | "auto"
  className?: string
  slots?: { InputBar?: ComponentType<InputBarSlotProps> }
  /** Keyed by `server__tool` or bare tool name; used for `tool-mcp__<server>__<tool>` parts. */
  toolRenderers?: Record<string, ComponentType<CustomToolRendererProps>>
}

export function AgentChat(props: AgentChatProps): JSX.Element

/** `@tutorio/agent-ui/tutorio` (tutorio/student-step.tsx): one plain-language step row, state as text and icon. */
export type StudentStepStatus = "pending" | "streaming" | "success" | "error"

export interface StudentStepProps {
  icon: ReactNode
  title: string
  detail: string
  status: StudentStepStatus
}

export function StudentStep(props: StudentStepProps): JSX.Element
