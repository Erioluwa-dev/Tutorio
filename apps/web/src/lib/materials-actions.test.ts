import { describe, expect, test } from "bun:test";
import type { MaterialsService, MaterialView } from "@tutorio/learning";
import { deleteMaterialFlow, uploadMaterialFlow } from "./materials-actions";

function fake(upload: Partial<MaterialView> | "rejected"): { svc: MaterialsService; calls: string[] } {
  const calls: string[] = [];
  const svc = {
    uploadMaterial: (userId: string, courseId: string) => {
      calls.push(`upload ${userId} ${courseId}`);
      return Promise.resolve(
        upload === "rejected"
          ? { ok: false, error: { code: "unsupported_type", message: "friendly rejection" } }
          : { ok: true, value: { status: "ready", noteCode: null, ...upload } },
      );
    },
    deleteMaterial: (userId: string, id: string) => {
      calls.push(`delete ${userId} ${id}`);
      return Promise.resolve({ ok: true, value: null });
    },
  } as unknown as MaterialsService;
  return { svc, calls };
}

describe("upload flow", () => {
  test("passes the session's user id, never one from the form", async () => {
    const { svc, calls } = fake({});
    const r = await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: new File(["%PDF-"], "a.pdf") });
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["upload alice c1"]);
  });

  test("a missing, empty or oversized file never reaches the service", async () => {
    const { svc, calls } = fake({});
    expect((await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: null })).ok).toBe(false);
    const empty = await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: new File([], "a.pdf") });
    expect(empty).toMatchObject({ ok: false, message: expect.stringContaining("empty") as unknown as string });
    const big = await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.pdf") });
    expect(big).toMatchObject({ ok: false, message: expect.stringContaining("10 MB") as unknown as string });
    expect(calls).toEqual([]);
  });

  test("rejections and failed reads become friendly messages", async () => {
    const rejected = await uploadMaterialFlow(fake("rejected").svc, "alice", { courseId: "c1", file: new File(["x"], "a.pdf") });
    expect(rejected).toEqual({ ok: false, message: "friendly rejection" });
    const failed = await uploadMaterialFlow(fake({ status: "failed", noteCode: "no_text" }).svc, "alice", { courseId: "c1", file: new File(["x"], "a.pdf") });
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining("readable text") as unknown as string });
  });

  test("delete passes the session user and validates the id", async () => {
    const { svc, calls } = fake({});
    expect((await deleteMaterialFlow(svc, "alice", "u1")).ok).toBe(true);
    expect((await deleteMaterialFlow(svc, "alice", "")).ok).toBe(false);
    expect(calls).toEqual(["delete alice u1"]);
  });
});
