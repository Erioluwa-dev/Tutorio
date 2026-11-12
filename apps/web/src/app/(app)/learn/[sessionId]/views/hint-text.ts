// Plain constants, kept out of the client form module so server components (feedback, landing) can read them.

/** What each rung of the ladder gives, so a student can choose how much help to ask for. */
export const HINT_LABELS: Record<number, string> = {
  1: "A nudge about where to look",
  2: "The idea to apply",
  3: "A similar worked example",
  4: "A partial solution",
  5: "The full solution",
};

/** What each rung costs, mirroring the mastery rules: level 1 keeps an answer independent, 5 pauses growth. */
export const HINT_COSTS: Record<number, string> = {
  1: "Your answer still counts as your own",
  2: "Counts toward progress, not as independent",
  3: "Counts toward progress, not as independent",
  4: "Counts toward progress, not as independent",
  5: "Pauses your level until a hint-free correct answer",
};
