import { expect, test } from "bun:test";
import { canClear, canGrant, canRetire, canReviewModule, type Reviewer } from "./reviewer-scope";

test("reviewers can act only within their role and institution", () => {
  const admin: Reviewer = { kind: "admin", userId: "a", email: "admin@example.com" };
  const teacher: Reviewer = { kind: "teacher", userId: "t", institution: "UNILAG", moduleCodes: ["COS101"] };
  const otherCode = { institution: "UNILAG", code: "MAT101" };
  const otherInstitution = { institution: "UNIBEN", code: "COS101" };
  expect(canReviewModule(teacher, { institution: "UNILAG", code: "COS101" })).toBe(true);
  expect(canReviewModule(teacher, otherCode)).toBe(false);
  expect(canReviewModule(teacher, otherInstitution)).toBe(false);
  expect(canReviewModule(teacher, null)).toBe(false);
  expect(canReviewModule({ ...teacher, moduleCodes: null }, otherCode)).toBe(true);
  expect(canReviewModule({ ...teacher, moduleCodes: [] }, { institution: "UNILAG", code: "COS101" })).toBe(false);
  expect(canReviewModule(admin, otherInstitution)).toBe(true);
  expect(canReviewModule(admin, null)).toBe(true);
  for (const can of [canClear, canGrant, canRetire]) {
    expect(can(admin)).toBe(true);
    expect(can(teacher)).toBe(false);
  }
});
