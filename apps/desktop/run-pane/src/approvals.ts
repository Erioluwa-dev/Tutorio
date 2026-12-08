import { loadApprovals, resolveApproval, type Approval, type Invoke } from "./host"

/**
 * Fired on window after either side (this pane or council.js's modal) resolves a request, so the
 * other one re-reads council_pending instead of showing a request that no longer exists.
 */
export const APPROVALS_CHANGED = "tutorio:approvals-changed"

export const APPROVAL_POLL_MS = 3000

const noop = (): void => undefined
const describe = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

/** Whether the pane's section is on screen. council.js flips it; nothing polls while it is false. */
export interface Activity {
  get: () => boolean
  set: (active: boolean) => void
  subscribe: (listener: () => void) => () => void
}

export function createActivity(initial = false): Activity {
  let active = initial
  const listeners = new Set<() => void>()
  return {
    get: () => active,
    set: (next) => {
      if (next === active) return
      active = next
      listeners.forEach((listener) => { listener() })
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export interface Timers {
  setInterval: (handler: () => void, ms: number) => unknown
  clearInterval: (handle: never) => void
}

export interface WatchOptions {
  active: boolean
  invoke: Invoke
  onItems: (items: Approval[]) => void
  onError: (message: string) => void
  target: EventTarget
  intervalMs?: number
  timers?: Timers
}

/**
 * Reads council_pending at once, then every interval and whenever APPROVALS_CHANGED fires.
 * Returns a stop function. While inactive it does nothing at all, so a hidden pane costs no calls.
 */
export function watchApprovals(options: WatchOptions): () => void {
  if (!options.active) return noop
  const timers = options.timers ?? globalThis
  let stopped = false
  let latest = 0
  const poll = () => {
    // Only the newest read may land: an older one could carry a request that was resolved since.
    const mine = ++latest
    loadApprovals(options.invoke).then(
      (items) => { if (!stopped && mine === latest) options.onItems(items) },
      // A failed poll keeps the last list; the next tick retries, as council.js does.
      (cause: unknown) => { if (!stopped && mine === latest) options.onError(`Approvals could not be loaded: ${describe(cause)}`) },
    )
  }
  poll()
  const handle = timers.setInterval(poll, options.intervalMs ?? APPROVAL_POLL_MS)
  options.target.addEventListener(APPROVALS_CHANGED, poll)
  return () => {
    stopped = true
    timers.clearInterval(handle as never)
    options.target.removeEventListener(APPROVALS_CHANGED, poll)
  }
}

export interface ResolverOptions {
  invoke: Invoke
  target: EventTarget
  onBusy: (ids: ReadonlySet<string>) => void
  onResolved: (id: string) => void
  onError: (message: string) => void
}

/** Resolves one request at a time per id: a second press while the first is in flight is ignored. */
export function createResolver(options: ResolverOptions): (id: string, approve: boolean) => Promise<void> {
  const inFlight = new Set<string>()
  const publish = () => { options.onBusy(new Set(inFlight)) }
  return async (id, approve) => {
    if (inFlight.has(id)) return
    inFlight.add(id)
    publish()
    try {
      await resolveApproval(options.invoke, id, approve)
      options.onResolved(id)
      options.target.dispatchEvent(new CustomEvent(APPROVALS_CHANGED))
    } catch (cause) {
      options.onError(`Couldn’t record the decision: ${describe(cause)}`)
    } finally {
      inFlight.delete(id)
      publish()
    }
  }
}
