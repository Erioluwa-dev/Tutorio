import type { MetadataRoute } from "next";

/** P-003: lets students install Tutorio on Android (and iOS through Add to Home Screen, with the apple icon in layout). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tutorio",
    short_name: "Tutorio",
    description: "Don't just get an explanation. Get to the point where you can actually do it.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#faf8f2",
    theme_color: "#2047ff",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
