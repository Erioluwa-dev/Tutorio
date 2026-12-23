"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "@/lib/sw-register";

/** P-003: registers the offline service worker once the page has loaded. Renders nothing. */
export function ServiceWorker() {
  useEffect(() => {
    void registerServiceWorker(navigator, process.env.NODE_ENV);
  }, []);
  return null;
}
