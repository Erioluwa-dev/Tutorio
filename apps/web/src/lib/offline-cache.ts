// P-003: the browser side of the offline caches that public/sw.js fills. Kept free of DOM types so it can be unit-tested.

/** Every cache the service worker owns starts with this (see public/sw.js). */
export const CACHE_PREFIX = "tutorio-";
/** The cache that holds the student's saved notes pages (see NOTES_CACHE in public/sw.js). */
export const NOTES_CACHE = "tutorio-notes-v1";

export interface CacheNames {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface WorkerLike {
  postMessage(message: unknown): void;
}

/**
 * Deletes every Tutorio cache, so a shared phone keeps none of the last student's notes after sign-out. Also tells the
 * active service worker to do the same, in case a page in another tab is mid-save. Never throws: a browser without the
 * Cache API has nothing to clear.
 */
export async function clearOfflineCaches(storage: CacheNames | undefined, worker: WorkerLike | null): Promise<void> {
  worker?.postMessage({ type: "clear-caches" });
  if (storage === undefined) return;
  try {
    const names = await storage.keys();
    await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX)).map((n) => storage.delete(n)));
  } catch (error) {
    // Storage can be blocked (private mode, quota); sign-out must still go ahead.
    console.warn("Could not clear offline caches", error);
  }
}

/** Clears the caches from a page: the browser's CacheStorage and the controlling service worker, when there are any. */
export async function clearOfflineCachesInBrowser(): Promise<void> {
  if (typeof window === "undefined") return;
  const storage = "caches" in window ? window.caches : undefined;
  const worker = "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
  await clearOfflineCaches(storage, worker);
}

/** Turns cached notes URLs into links for the offline page. Anything that is not a notes page is left out. */
export function savedNotesLinks(urls: string[]): { href: string; label: string }[] {
  const out: { href: string; label: string }[] = [];
  for (const raw of urls) {
    const url = new URL(raw);
    if (!/^\/semester\/[^/]+\/notes\/?$/.test(url.pathname)) continue;
    const topic = url.searchParams.get("topic");
    out.push({
      href: url.pathname + url.search,
      label: topic === null ? "Summary sheet" : `Topic ${topic} revision sheet`,
    });
  }
  return out;
}
