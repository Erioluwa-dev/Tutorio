import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Host lookups shared by the Python and C sandboxes: where Node and the installed runtime packages are.

export function findNode(): string | null {
  if (/(^|[\\/])node(\.exe)?$/.test(process.execPath)) return process.execPath;
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    for (const name of ["node", "node.exe"]) {
      // Node is supplied by the runtime host; its PATH locations are not bundle assets.
      const candidate = join(/* turbopackIgnore: true */ dir, name);
      if (existsSync(/* turbopackIgnore: true */ candidate)) return candidate;
    }
  }
  return null;
}

/** The file a bare package name resolves to (its entry point), or null when it is not installed. */
export function packageEntry(name: string): string | null {
  const cwdBase = pathToFileURL(join(/* turbopackIgnore: true */ process.cwd(), "package.json")).href;
  for (const base of [import.meta.url, cwdBase]) {
    const resolve = createRequire(base).resolve;
    try {
      return resolve(name);
    } catch {
      // Bundled server code resolves workspace-only runtime packages from the learning manifest.
      try {
        return createRequire(resolve("@tutorio/learning/package.json")).resolve(name);
      } catch {
        // Not resolvable from this base; try the next one.
      }
    }
  }
  return null;
}

/** Resolve installed package locations at runtime; Next explicitly traces these assets in next.config.ts. */
export function packageDir(name: string): string | null {
  for (const base of [import.meta.url, pathToFileURL(join(/* turbopackIgnore: true */ process.cwd(), "package.json")).href]) {
    try {
      return dirname(createRequire(base).resolve(name));
    } catch {
      // Not resolvable from this base; try the next one.
    }
  }
  return null;
}
