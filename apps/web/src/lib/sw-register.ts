// P-003: registers public/sw.js. Kept free of DOM types so it can be unit-tested.

export interface NavigatorLike {
  serviceWorker?: { register(url: string, options: { scope: string }): Promise<unknown> };
}

/** Registers the service worker in production builds only. Returns whether it registered; never throws. */
export async function registerServiceWorker(nav: NavigatorLike, nodeEnv: string | undefined): Promise<boolean> {
  if (nodeEnv !== "production" || nav.serviceWorker === undefined) return false;
  try {
    await nav.serviceWorker.register("/sw.js", { scope: "/" });
    return true;
  } catch (error) {
    console.warn("Service worker registration failed", error);
    return false;
  }
}
