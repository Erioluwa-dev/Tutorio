import { setPaperSharing as setPaperSharingRows, type PaperSharingChange } from "@tutorio/db";
import { fail, ok } from "../env";
import type { Result } from "../types";
import type { PastPaperOptions } from "./env";

export async function setPaperSharing(
  env: Pick<PastPaperOptions, "db" | "now">, userId: string, paperId: string, on: boolean,
): Promise<Result<PaperSharingChange>> {
  const result = await setPaperSharingRows(env.db, userId, paperId, on, env.now());
  return result === null ? fail("not_found", "paper not found") : ok(result);
}
