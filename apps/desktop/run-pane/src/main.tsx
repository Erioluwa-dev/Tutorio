import { createRoot } from "react-dom/client"
import "@tutorio/agent-ui/styles.css"
import "./run-pane.css"
import { RunPane } from "./run-pane"
import { tauriBridge } from "./host"

declare global {
  interface Window {
    /** Called by council.js when the Council view opens; the rest of the UI is vanilla JS. */
    TutorioRunPane?: { mount: (element: HTMLElement) => void }
  }
}

const mounted = new WeakSet<HTMLElement>()

window.TutorioRunPane = {
  mount(element) {
    if (mounted.has(element)) return
    mounted.add(element)
    const bridge = tauriBridge()
    if (!bridge) {
      // Opened in a plain browser (screenshots, design review): there is no backend to ask, so say so.
      element.textContent = "The run pane needs the Tutorio desktop app."
      return
    }
    createRoot(element).render(<RunPane bridge={bridge} />)
  },
}
