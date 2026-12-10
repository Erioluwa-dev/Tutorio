// First: macOS 12's WebKit needs these before any other module runs.
import "@tutorio/agent-ui/legacy-webkit"
import { createRoot } from "react-dom/client"
import "@tutorio/agent-ui/styles.css"
import "./chat-pane.css"
import { CHAT_SHOWN, ChatPane } from "./chat-pane"
import { Recoverable, crashDetail } from "./error-boundary"
import { logUiEvent, tauriInvoke, tauriListen } from "./host"

declare global {
  interface Window {
    /** Called by app.js when the Chat view opens; the rest of the UI is vanilla JS. */
    TutorioChatPane?: { mount: (element: HTMLElement | null) => void }
  }
}

const mounted = new WeakSet<HTMLElement>()

window.TutorioChatPane = {
  mount(element) {
    // app.js passes getElementById's result, which is null if index.html lost the root.
    if (!element) {
      console.error("TutorioChatPane.mount: the mount element was not found (expected #chat-pane-root).")
      return
    }
    // Mounted once and kept while hidden, so a reply that arrives while another view is open is not lost.
    if (mounted.has(element)) {
      window.dispatchEvent(new Event(CHAT_SHOWN))
      return
    }
    mounted.add(element)
    const invoke = tauriInvoke()
    if (!invoke) {
      // Opened in a plain browser: there is no backend to ask, so say so.
      element.textContent = "Chat needs the Tutorio desktop app."
      return
    }
    const listen = tauriListen()
    const onError = (error: unknown, info: Parameters<typeof crashDetail>[1]) => {
      console.error("Chat pane render error:", error, info.componentStack)
      logUiEvent(invoke, "chat_pane_error", crashDetail(error, info))
    }
    createRoot(element).render(<Recoverable onError={onError} render={() => <ChatPane invoke={invoke} listen={listen} />} />)
  },
}
