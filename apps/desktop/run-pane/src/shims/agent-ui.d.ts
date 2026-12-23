// Types for `@tutorio/agent-ui` as this island uses it. tsconfig maps the package here so strict mode does not follow the
// vendored Agent Elements sources (they are checked by packages/agent-ui's own tsconfig). Vite still bundles the real
// package. Keep in step with packages/agent-ui/src (an-agent-chat.tsx, types/ui-message.ts, tutorio/approval-card.tsx).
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

export interface AgentChatProps {
  messages: readonly UIMessage[]
  onSend: (message: { content: string }) => void
  onStop: () => void
  status: "ready" | "submitted" | "streaming" | "error"
  theme: ChatTheme
  colorMode?: "light" | "dark" | "auto"
  slots?: { InputBar?: ComponentType<never> }
}

export function AgentChat(props: AgentChatProps): JSX.Element

export interface ApprovalAction {
  label: string
  onClick: () => void
}

export interface ApprovalCardProps {
  title: string
  body?: ReactNode
  primary: ApprovalAction
  secondary?: ApprovalAction
  disabled?: boolean
}

export function ApprovalCard(props: ApprovalCardProps): JSX.Element
