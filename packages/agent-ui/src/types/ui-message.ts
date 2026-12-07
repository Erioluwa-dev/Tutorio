// Local stand-ins for the few `ai` (Vercel AI SDK) types Agent Elements used,
// so this package has no dependency on `ai` or `@ai-sdk/react`.

export type ChatStatus = "submitted" | "streaming" | "ready" | "error"

/** A message part. Tool parts are `tool-<name>` / `dynamic-tool`; the rest of the fields vary by part type. */
export interface UIMessagePart {
  type: string
  text?: string
  state?: string
  [key: string]: unknown
}

export interface UIMessage {
  id: string
  role: "system" | "user" | "assistant"
  parts: UIMessagePart[]
  metadata?: unknown
}
