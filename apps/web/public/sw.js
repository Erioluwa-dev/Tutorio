/* Tutorio service worker (P-003).
 *
 * Caches only two things:
 *   1. The app shell: the offline page, the manifest, icons and Next's hashed static build files (public, immutable).
 *   2. The signed-in student's own saved study notes pages (/semester/<module>/notes), so they open offline.
 * No other authenticated response is cached: other pages, API calls, server actions and RSC fetches go to the network,
 * and a page that needs the server shows /offline when there is no connection. Sign-out deletes every tutorio-* cache
 * (from the page, and through the "clear-caches" message).
 */

const VERSION = "v1";
const PREFIX = "tutorio-";
const SHELL_CACHE = PREFIX + "shell-" + VERSION;
const NOTES_CACHE = PREFIX + "notes-" + VERSION;
const OFFLINE_URL = "/offline";
const PRECACHE = [OFFLINE_URL, "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

function isNotesPage(pathname) {
  return /^\/semester\/[^/]+\/notes\/?$/.test(pathname);
}

function isShellAsset(pathname) {
  return pathname.startsWith("/_next/static/") || pathname.startsWith("/icons/") || pathname === "/manifest.webmanifest";
}

/** Only a plain same-origin 200 that was not redirected (a signed-out visit redirects to sign-in) may be stored. */
function storable(response) {
  return response.ok && !response.redirected && response.type === "basic";
}

function deleteAll(keep) {
  return caches
    .keys()
    .then((names) => Promise.all(names.filter((n) => n.startsWith(PREFIX) && !keep.includes(n)).map((n) => caches.delete(n))));
}

function offlinePage(error) {
  return caches.match(OFFLINE_URL).then((page) => {
    if (page === undefined) throw error;
    return page;
  });
}

function cacheFirst(request) {
  return caches.open(SHELL_CACHE).then((cache) =>
    cache.match(request).then((hit) => {
      if (hit !== undefined) return hit;
      return fetch(request).then((response) => {
        if (storable(response)) cache.put(request, response.clone());
        return response;
      });
    }),
  );
}

function notesNetworkFirst(request) {
  return caches.open(NOTES_CACHE).then((cache) =>
    fetch(request).then(
      (response) => {
        if (storable(response)) cache.put(request, response.clone());
        return response;
      },
      (error) => cache.match(request).then((hit) => (hit === undefined ? offlinePage(error) : hit)),
    ),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(deleteAll([SHELL_CACHE, NOTES_CACHE]).then(() => self.clients.claim()));
});

self.addEventListener("message", (event) => {
  if (event.data !== null && typeof event.data === "object" && event.data.type === "clear-caches") {
    event.waitUntil(deleteAll([]));
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isShellAsset(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  // Only full page loads are handled; RSC and data fetches (client navigation, API) stay with the browser.
  if (request.mode !== "navigate" || request.headers.get("rsc") !== null) return;
  if (isNotesPage(url.pathname)) {
    event.respondWith(notesNetworkFirst(request));
    return;
  }
  event.respondWith(fetch(request).catch(offlinePage));
});
