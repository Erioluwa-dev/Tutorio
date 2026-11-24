import type { MaterialKindHandler } from "@tutorio/learning";
import { getKeyMarkSchemeHandler } from "./server";

/**
 * Registry of per-kind upload handlers (contract C-3 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task adds its handler with one line.
 */
export const materialHandlers: MaterialKindHandler[] = [
  // E-007: mark schemes. Looked up when an upload event happens, so this file loads without a database.
  { kinds: ["mark_scheme"], onReady: (u) => getKeyMarkSchemeHandler().onReady(u), onDelete: (d) => getKeyMarkSchemeHandler().onDelete?.(d) ?? Promise.resolve() },
];
