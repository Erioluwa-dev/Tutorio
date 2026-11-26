export type Reviewer =
  | { kind: "admin"; userId: string; email: string }
  | { kind: "teacher"; userId: string; institution: string; moduleCodes: readonly string[] | null };

export function canReviewModule(reviewer: Reviewer, module: { institution: string; code: string } | null): boolean {
  return reviewer.kind === "admin" ||
    (module !== null && reviewer.institution === module.institution &&
      (reviewer.moduleCodes === null || reviewer.moduleCodes.includes(module.code)));
}

export const canRetire = (reviewer: Reviewer): reviewer is Extract<Reviewer, { kind: "admin" }> => reviewer.kind === "admin";
export const canClear = canRetire;
export const canGrant = canRetire;
