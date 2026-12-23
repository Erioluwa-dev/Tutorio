// What app.js asks of the pane: which conversation to show, and where the shell keeps its top bar. app.js is a classic
// script, so it talks through TutorioChatPane.mount (main.tsx) and this store carries each request into React.

export interface ShellRequest {
  /** The conversation to show; null is the general one. */
  courseId: string | null
  /** The top bar's slot for the course's goal; without one the pane draws it above the thread. */
  header: HTMLElement | null
  onOpenCourse: (courseId: string) => void
  onCreateCourse: () => void
  /** Goes up each time Chat is shown, so the pane re-reads what may have changed in another view. */
  shown: number
}

export interface Shell {
  get: () => ShellRequest
  subscribe: (listener: () => void) => () => void
  show: (request: Partial<Omit<ShellRequest, "shown">>) => void
}

const noop = () => undefined

export function createShell(): Shell {
  let request: ShellRequest = { courseId: null, header: null, onOpenCourse: noop, onCreateCourse: noop, shown: 0 }
  const listeners = new Set<() => void>()
  return {
    get: () => request,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    show: (next) => {
      request = { ...request, courseId: null, ...next, shown: request.shown + 1 }
      for (const listener of listeners) listener()
    },
  }
}
