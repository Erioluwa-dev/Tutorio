import { Component, useState, type ErrorInfo, type ReactNode } from "react"
import { errorText } from "./host"

interface BoundaryProps {
  children: ReactNode
  onError: (error: unknown, info: ErrorInfo) => void
  onReload: () => void
}

/**
 * Catches a render error anywhere in the pane. Without it React unmounts the whole tree and main.tsx's mount guard
 * never draws it again, so the pane stayed blank until the app restarted (0.5.7).
 */
export class ChatErrorBoundary extends Component<BoundaryProps, { error: unknown }> {
  override state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error: error ?? new Error("Unknown error") }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.props.onError(error, info)
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children
    return <ChatCrashed message={errorText(this.state.error)} onReload={this.props.onReload} />
  }
}

export function ChatCrashed({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <div className="chat-pane chat-crashed" role="alert">
      <p className="chat-crashed-title">Chat hit an error</p>
      <p className="chat-crashed-message">{message}</p>
      <p>Your conversation is saved. Reload the chat to carry on.</p>
      <button type="button" className="chat-crashed-reload" onClick={onReload}>Reload chat</button>
    </div>
  )
}

/** The text a crash is logged with: the message and the top of the component stack, which names the renderer. */
export function crashDetail(error: unknown, info: ErrorInfo): string {
  const where = (info.componentStack ?? "").trim().split("\n").slice(0, 3).map((line) => line.trim()).join(" < ")
  return where ? `${errorText(error)} (in ${where})` : errorText(error)
}

/** Remounts its children from scratch on Reload chat: a new key gives the pane fresh state and a fresh load. */
export function Recoverable({ render, onError }: { render: () => ReactNode; onError: (error: unknown, info: ErrorInfo) => void }) {
  const [generation, setGeneration] = useState(0)
  return (
    <ChatErrorBoundary key={generation} onError={onError} onReload={() => { setGeneration((g) => g + 1) }}>
      {render()}
    </ChatErrorBoundary>
  )
}
