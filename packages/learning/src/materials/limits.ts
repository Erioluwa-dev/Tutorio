export interface MaterialLimits {
  /** Per file. docs/07 sets 10 MB. */
  maxFileBytes: number;
  /** Accepted uploads per student in the last 24 hours (deleting a file does not give the slot back). */
  maxFilesPerDay: number;
  /** Total bytes per student in the last 24 hours. */
  maxBytesPerDay: number;
}

export const MATERIAL_LIMITS: MaterialLimits = {
  maxFileBytes: 10 * 1024 * 1024,
  maxFilesPerDay: 20,
  maxBytesPerDay: 100 * 1024 * 1024,
};

/** Model calls one upload can cause: at most one transcription plus this many concept-mapping batches. */
export const MAPPING = {
  chunksPerCall: 12,
  maxCalls: 8,
  maxConceptsPerChunk: 3,
  maxConceptsInPrompt: 60,
} as const;

/** An upload still "processing" after this long was abandoned (the request died); the list shows it as timed out. */
export const STALE_PROCESSING_MS = 10 * 60 * 1000;

/** Figures kept from one file. Each becomes a passage of its own, so this also bounds what one picture adds to a module. */
export const MAX_FIGURES_PER_FILE = 12;
