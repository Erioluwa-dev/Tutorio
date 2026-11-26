import { listTeacherGrants, listTeacherInstitutions } from "@tutorio/db";
import { requireAdminReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";
import { Teachers } from "./_backend/teachers";

export default async function TeachersPage() {
  const admin = await requireAdminReviewer();
  const db = getDb();
  const [grants, institutions] = await Promise.all([listTeacherGrants(db, admin), listTeacherInstitutions(db, admin)]);
  return <Teachers grants={grants} institutions={institutions} />;
}
