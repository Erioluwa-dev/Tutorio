import type { MaterialKindHandler } from "@tutorio/learning";

/**
 * Registry of per-kind upload handlers (contract C-3 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task adds its handler with one line.
 */
export const materialHandlers: MaterialKindHandler[] = [];
