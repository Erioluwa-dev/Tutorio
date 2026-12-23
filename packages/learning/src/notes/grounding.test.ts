import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { citationLabel, CitationSchema } from "@tutorio/core";
import { course, createMaterialUpload, insertMaterialChunks, seedCurriculum, updateMaterialUpload, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { groundingFor } from "./grounding";

describe("citation origin (CD-001)", () => {
  test("grounding marks described figures and leaves page text untouched", async () => {
    const db = await createTestDb();
    await seedCurriculum(db, recursionCurriculum);
    await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
    await db.insert(course).values({ id: "c1", userId: "alice", curriculumId: recursionCurriculum.id });
    const now = new Date("2026-03-01T12:00:00Z");
    await createMaterialUpload(db, "alice", { id: "u1", kind: "notes", courseId: "c1", fileName: "tree.png", mimeType: "image/png", sizeBytes: 10, storageKey: "k" }, now);
    await insertMaterialChunks(db, "alice", "u1", { courseId: "c1" }, [
      { id: "k1", position: 0, text: "Zebra notes on trees.", origin: "transcribed" },
      { id: "k2", position: 1, text: "Figure (tree): a zebra tree.", origin: "ai_described" },
    ]);
    await updateMaterialUpload(db, "alice", "u1", { status: "ready", extraction: "ai", chunkCount: 2 }, now);
    const g = await groundingFor({ db }, "alice", [], { owner: { courseId: "c1" }, terms: ["zebra"], limit: 5 });
    const byPassage = new Map(g.refs.map((r) => [r.passage, r.origin]));
    expect(byPassage.get(2)).toBe("ai_described");
    expect(byPassage.get(1)).toBe("transcribed");
    const described = g.refs.find((r) => r.origin === "ai_described");
    expect(described ? citationLabel(described) : "").toBe("tree.png, passage 2 (described by AI)");
  });
});

describe("citationLabel", () => {
  const base = { n: 1, uploadId: "u", fileName: "f.pdf", pageFrom: 2, pageTo: 3 };
  test("only AI-described passages say so, on pages or passages", () => {
    expect(citationLabel(base)).toBe("f.pdf, pp. 2–3");
    expect(citationLabel({ ...base, origin: "transcribed" })).toBe("f.pdf, pp. 2–3");
    expect(citationLabel({ ...base, origin: "ai_described" })).toBe("f.pdf, pp. 2–3 (described by AI)");
    expect(citationLabel({ ...base, pageFrom: null, pageTo: null, passage: 4, origin: "ai_described" })).toBe("f.pdf, passage 4 (described by AI)");
  });
  test("stored citations without an origin stay valid", () => {
    expect(CitationSchema.safeParse(base).success).toBe(true);
    expect(CitationSchema.safeParse({ ...base, origin: "other" }).success).toBe(false);
  });
});
