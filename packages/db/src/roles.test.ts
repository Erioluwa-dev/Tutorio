import { expect, test } from "bun:test";
import type { Reviewer } from "@tutorio/core";
import { getActiveTeacherRole, grantTeacherRole, listTeacherGrants, revokeTeacherRole } from "./repo/roles";
import { seedModules } from "./repo/modules";
import { user } from "./schema";
import { createTestDb } from "./testing";

const admin = { kind: "admin", userId: "a", email: "admin@example.com" } satisfies Reviewer;
const grantedAt = new Date("2026-11-26T12:00:00Z");
const revokedAt = new Date("2026-11-26T13:00:00Z");

test("grants an existing account, rejects invalid scope, and retains dated grant and revoke history", async () => {
  const db = await createTestDb();
  await db.insert(user).values({ id: "teacher", name: "Teacher", email: "teacher@example.com" });
  await seedModules(db, [{
    institution: "UNILAG", programme: "CS", level: 100, semester: "first",
    code: "COS101", title: "Computing", topics: [], domain: "computing",
  }]);
  expect(await grantTeacherRole(db, admin, "missing@example.com", "UNILAG", null, grantedAt)).toBe("account_not_found");
  expect(await grantTeacherRole(db, admin, "teacher@example.com", "UNILAG", ["MAT101"], grantedAt)).toBe("invalid_scope");
  expect(await grantTeacherRole(db, admin, " TEACHER@Example.com ", " unilag ", ["cos101", "COS101"], grantedAt)).toBe("granted");
  expect(await getActiveTeacherRole(db, "teacher")).toEqual({
    kind: "teacher", userId: "teacher", institution: "UNILAG", moduleCodes: ["COS101"],
  });
  expect(await grantTeacherRole(db, admin, "teacher@example.com", "UNILAG", null, grantedAt)).toBe("already_granted");
  const [grant] = await listTeacherGrants(db, admin);
  expect(grant).toMatchObject({ email: "teacher@example.com", grantedBy: admin.email, grantedAt, revokedAt: null });
  if (grant === undefined) throw new Error("Missing grant");
  expect(await revokeTeacherRole(db, admin, grant.id, revokedAt)).toBe(true);
  expect(await revokeTeacherRole(db, admin, grant.id, revokedAt)).toBe(false);
  expect(await getActiveTeacherRole(db, "teacher")).toBeNull();
  expect(await listTeacherGrants(db, admin)).toEqual([{ ...grant, revokedBy: admin.email, revokedAt }]);
  expect(await grantTeacherRole(db, admin, "teacher@example.com", "UNILAG", null, revokedAt)).toBe("granted");
  expect(await revokeTeacherRole(db, admin, grant.id, revokedAt)).toBe(false);
  expect(await getActiveTeacherRole(db, "teacher")).toMatchObject({ moduleCodes: null });
});
