import { expect, test } from "bun:test";
import { grantTeacherRole, module, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { adminAccess } from "../app/(app)/admin/queue";
import { resolveReviewer } from "./reviewer";

test("admits active teachers to key review while keeping the existing admin page admin-only", async () => {
  const db = await createTestDb();
  const admin = { kind: "admin", userId: "a", email: "admin@example.com" } as const;
  const teacherSession = { user: { id: "t", email: "teacher@example.com" } };
  const adminSession = { user: { id: "a", email: "admin@example.com" } };
  const env = { ADMIN_EMAILS: admin.email };
  await db.insert(user).values({ ...teacherSession.user, name: "Teacher" });
  await db.insert(module).values({ id: "m", institution: "UNILAG", code: "COS101", programme: "CS", level: 100, semester: "first", title: "Computing", domain: "computing", topics: [] });
  expect(await resolveReviewer(db, null, env)).toBeNull();
  expect(await resolveReviewer(db, teacherSession, env)).toBeNull();
  expect(await resolveReviewer(db, adminSession, env)).toEqual(admin);
  expect(await grantTeacherRole(db, admin, teacherSession.user.email, "UNILAG", ["COS101"], new Date())).toBe("granted");
  expect(await resolveReviewer(db, teacherSession, env)).toEqual({
    kind: "teacher", userId: "t", institution: "UNILAG", moduleCodes: ["COS101"],
  });
  expect(adminAccess(teacherSession, env)).toBe("not-found");
});
