import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

// The webview's CSP is `default-src 'self'; style-src 'self'` and `frontendDist` is `../ui`, so the build must be plain
// files in apps/desktop/ui with fixed names (index.html links them) and no inline script or style. One IIFE script and
// one stylesheet; no html entry, because index.html is hand-written like the rest of ui/.
export default defineConfig({
  plugins: [react()],
  // agent-ui keeps its own react in its node_modules; two copies would break hooks, so every import resolves to this package's.
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    // The macOS build supports Monterey, whose WKWebView can be Safari 15's: syntax is lowered to it. APIs it lacks are
    // polyfilled by @tutorio/agent-ui/legacy-webkit, and GFM's lookbehind is avoided in agent-ui's markdown.
    target: ["es2020", "safari15"],
    outDir: "../ui/chat-pane",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: "src/main.tsx",
      output: { format: "iife", entryFileNames: "chat-pane.js", assetFileNames: "chat-pane.[ext]" },
    },
  },
})
