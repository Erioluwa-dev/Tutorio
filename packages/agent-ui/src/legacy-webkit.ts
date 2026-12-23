// macOS 12 Monterey shipped Safari 15.0, whose WKWebView lacks Array/String.prototype.at and Object.hasOwn (Safari
// 15.4). The panes and react-markdown call them, so without these the chat pane never drew on an un-updated Monterey.
// Import this module before anything else in a pane's entry.

function relativeIndex(length: number, index: number): number | undefined {
  const n = Math.trunc(index) || 0
  const at = n < 0 ? length + n : n
  return at >= 0 && at < length ? at : undefined
}

function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false })
}

/** Installs whichever of the three is missing; returns their names. */
export function installLegacyWebKitPolyfills(): string[] {
  const installed: string[] = []
  if (!("at" in Array.prototype)) {
    define(Array.prototype, "at", function at(this: unknown[], index: number) {
      const i = relativeIndex(this.length, index)
      return i === undefined ? undefined : this[i]
    })
    installed.push("Array.prototype.at")
  }
  if (!("at" in String.prototype)) {
    define(String.prototype, "at", function at(this: string, index: number) {
      const text = String(this)
      const i = relativeIndex(text.length, index)
      return i === undefined ? undefined : text.charAt(i)
    })
    installed.push("String.prototype.at")
  }
  if (!("hasOwn" in Object)) {
    define(Object, "hasOwn", (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key))
    installed.push("Object.hasOwn")
  }
  return installed
}

installLegacyWebKitPolyfills()
