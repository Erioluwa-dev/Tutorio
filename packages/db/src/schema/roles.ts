import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "../schema";

export const userRole = pgTable("user_role", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["teacher"] }).notNull(),
  institution: text("institution").notNull(),
  moduleCodes: jsonb("module_codes").$type<string[]>(),
  grantedBy: text("granted_by").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  revokedBy: text("revoked_by"),
}, (t) => [
  check("user_role_teacher", sql`${t.role} = 'teacher'`),
  uniqueIndex("user_role_active_user_uq").on(t.userId).where(sql`${t.revokedAt} IS NULL`),
]);
