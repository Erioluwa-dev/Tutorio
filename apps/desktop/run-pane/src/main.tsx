// First: macOS 12's WebKit needs these before any other module runs.
import "@tutorio/agent-ui/legacy-webkit"
import { createRoot } from "react-dom/client"
import "@tutorio/agent-ui/styles.css"
import "./run-pane.css"
import { RunPane, paneActivity } from "./run-pane"
import { tauriBridge } from "./host"

declare global {
  interface Window {
    /** Called by council.js; the rest of the UI is vanilla JS. */
    TutorioRunPane?: {
      mount: (element: HTMLElement | null) => void
      /** True while the pane's section is on screen; the pane polls for approvals only then. */
      setActive: (active: boolean) => void
    }
  }
}

const mounted = new WeakSet<HTMLElement>()

window.TutorioRunPane = {
  mount(element) {
    // council.js passes getElementById's result, which is null if index.html lost the root.
    if (!element) {
      console.error("TutorioRunPane.mount: the mount element was not found (expected #run-pane-root).")
      return
    }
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
  setActive(active) {
    paneActivity.set(active)
  },
}
