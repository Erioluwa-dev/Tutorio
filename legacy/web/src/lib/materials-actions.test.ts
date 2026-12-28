import { describe, expect, test } from "bun:test";
import type { MaterialsService, MaterialView } from "@tutorio/learning";
import { deleteMaterialFlow, rereadMaterialFlow, uploadMaterialFlow, uploadModuleMaterialFlow } from "./materials-actions";

function fake(upload: Partial<MaterialView> | "rejected"): { svc: MaterialsService; calls: string[] } {
  const calls: string[] = [];
  const reply = () =>
    Promise.resolve(
      upload === "rejected"
        ? { ok: false, error: { code: "unsupported_type", message: "friendly rejection" } }
        : { ok: true, value: { status: "ready", noteCode: null, ...upload } },
    );
  const svc = {
    uploadMaterial: (userId: string, courseId: string, _file: unknown, options?: { kind?: string }) => {
      calls.push(`upload ${userId} ${courseId} ${options?.kind ?? "-"}`);
      return reply();
    },
    uploadModuleMaterial: (userId: string, moduleId: string, _file: unknown, options?: { kind?: string }) => {
      calls.push(`module ${userId} ${moduleId} ${options?.kind ?? "-"}`);
      return reply();
    },
    rereadMaterial: (userId: string, id: string) => {
      calls.push(`reread ${userId} ${id}`);
      return id === "scan" ? Promise.resolve({ ok: true, value: {} }) : Promise.resolve({ ok: false, error: { code: "daily_limit", message: "limit reached" } });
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
    expect(calls).toEqual(["upload alice c1 notes"]);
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

  test("the chosen kind is passed on, a missing one means notes and an unknown one is refused", async () => {
    const { svc, calls } = fake({});
    const file = new File(["x"], "a.pdf");
    expect((await uploadMaterialFlow(svc, "alice", { courseId: "c1", file, kind: "past_paper" })).ok).toBe(true);
    expect((await uploadMaterialFlow(svc, "alice", { courseId: "c1", file, kind: "" })).ok).toBe(true);
    const bad = await uploadMaterialFlow(svc, "alice", { courseId: "c1", file, kind: "secret_exam" });
    expect(bad).toMatchObject({ ok: false, message: expect.stringContaining("kind of file") as unknown as string });
    expect((await uploadMaterialFlow(svc, "alice", { courseId: "c1", file, kind: 7 })).ok).toBe(false);
    expect(calls).toEqual(["upload alice c1 past_paper", "upload alice c1 notes"]);
  });

  test("delete passes the session user and validates the id", async () => {
    const { svc, calls } = fake({});
    expect((await deleteMaterialFlow(svc, "alice", "u1")).ok).toBe(true);
    expect((await deleteMaterialFlow(svc, "alice", "")).ok).toBe(false);
    expect(calls).toEqual(["delete alice u1"]);
  });
});

describe("reread flow", () => {
  test("passes the session user, validates the id and relays the service's message", async () => {
    const { svc, calls } = fake({});
    expect((await rereadMaterialFlow(svc, "alice", "scan")).ok).toBe(true);
    expect(await rereadMaterialFlow(svc, "alice", "other")).toEqual({ ok: false, message: "limit reached" });
    expect((await rereadMaterialFlow(svc, "alice", "")).ok).toBe(false);
    expect((await rereadMaterialFlow(svc, "alice", 7)).ok).toBe(false);
    expect(calls).toEqual(["reread alice scan", "reread alice other"]);
  });
});

describe("module upload flow", () => {
  test("uses the session's user, the module id and the chosen kind", async () => {
    const { svc, calls } = fake({});
    const r = await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file: new File(["%PDF-"], "MTH101 PQ.pdf"), kind: "past_paper" });
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["module alice m1 past_paper"]);
  });

  test("bad input never reaches the service", async () => {
    const { svc, calls } = fake({});
    const file = new File(["x"], "a.pdf");
    expect((await uploadModuleMaterialFlow(svc, "alice", { moduleId: "", file })).ok).toBe(false);
    expect((await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file: "not a file" })).ok).toBe(false);
    expect((await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file, kind: "nope" })).ok).toBe(false);
    expect((await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file: new File([], "a.pdf") })).ok).toBe(false);
    expect((await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.pdf") })).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  test("a rejection (for example not enrolled) and a failed read become friendly messages", async () => {
    const file = new File(["x"], "a.pdf");
    expect(await uploadModuleMaterialFlow(fake("rejected").svc, "alice", { moduleId: "m1", file })).toEqual({ ok: false, message: "friendly rejection" });
    const failed = await uploadModuleMaterialFlow(fake({ status: "failed", noteCode: "no_text" }).svc, "alice", { moduleId: "m1", file });
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining("readable text") as unknown as string });
  });
});

describe("pasted pictures", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  test("a real pasted image goes through the same upload path as a picked file", async () => {
    const { svc, calls } = fake({});
    const r = await uploadModuleMaterialFlow(svc, "alice", { moduleId: "m1", file: new File([png], "pasted-image-1.png", { type: "image/png" }), kind: "notes", pasted: "1" });
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["module alice m1 notes"]);
  });

  test("a pasted file that is not a PNG, JPEG or WebP never reaches the service, whatever its name or type says", async () => {
    const { svc, calls } = fake({});
    const fake1 = new File(["%PDF-1.7 hello world"], "pasted-image-1.png", { type: "image/png" });
    const r = await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: fake1, pasted: "1" });
    expect(r).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  test("a pasted file over the size cap is refused like any upload", async () => {
    const { svc, calls } = fake({});
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "pasted-image-1.png", { type: "image/png" });
    expect(await uploadMaterialFlow(svc, "alice", { courseId: "c1", file: big, pasted: "1" })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });
});
