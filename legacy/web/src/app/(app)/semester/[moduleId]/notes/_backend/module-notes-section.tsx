import Link from "next/link";
import { getMaterials } from "@/lib/server";

export async function ModuleNotesSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  if (!(await getMaterials().isEnrolled(userId, moduleId))) return null;
  return (
    <section aria-labelledby="module-sheets-heading">
      <h2 id="module-sheets-heading">Study sheets</h2>
      <Link className="btn btn-secondary" href={"/semester/" + encodeURIComponent(moduleId) + "/notes"}>
        Open study sheets
      </Link>
    </section>
  );
}
