import { describe, expect, test } from "bun:test";
import type { DropNotesService, MaterialsService } from "@tutorio/learning";
import { addDropFileFlow, addDropTextFlow, createDropFlow, decideTopicFlow, deleteDropFlow, requestDropNotesFlow } from "./drops-actions";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fake(upload: { status?: string; noteCode?: string | null; duplicate?: boolean } | "rejected"): { svc: MaterialsService; calls: string[] } {
  const calls: string[] = [];
  const svc = {
    createDrop: (userId: string, moduleId: string, input: { title: string; takenOn: string }) => {
      calls.push(`create ${userId} ${moduleId} ${input.title} ${input.takenOn}`);
      return Promise.resolve({ ok: true, value: { id: "d1" } });
    },
    addToDrop: (userId: string, dropId: string, item: { file?: { name: string }; text?: string }) => {
      calls.push(`add ${userId} ${dropId} ${item.file?.name ?? "text"}`);
      if (upload === "rejected") return Promise.resolve({ ok: false, error: { code: "drop_full", message: "full" } });
      return Promise.resolve({ ok: true, value: { upload: { id: "u1", status: upload.status ?? "ready", noteCode: upload.noteCode ?? null }, duplicate: upload.duplicate ?? false } });
    },
    deleteMaterial: (userId: string, id: string) => {
      calls.push(`remove ${userId} ${id}`);
      return Promise.resolve({ ok: true, value: null });
    },
    acceptTopic: (userId: string, id: string) => {
      calls.push(`accept ${userId} ${id}`);
      if (id === "cap") return Promise.resolve({ ok: false, error: { code: "topic_limit", message: "5 today" } });
      return Promise.resolve(id === "t1" ? { ok: true, value: { dropId: "d1", conceptId: "c1" } } : { ok: false, error: { code: "not_found", message: "gone" } });
    },
    dismissTopic: (userId: string, id: string) => {
      calls.push(`dismiss ${userId} ${id}`);
      return Promise.resolve(id === "t1" ? { dropId: "d1" } : null);
    },
    deleteDrop: (userId: string, id: string) => {
      calls.push(`delete ${userId} ${id}`);
      return Promise.resolve(id === "d1" ? { ok: true, value: null } : { ok: false, error: { code: "not_found", message: "gone" } });
    },
  } as unknown as MaterialsService;
  return { svc, calls };
}

describe("class drop flows", () => {
  test("create uses the session's user and returns the new drop id", async () => {
    const { svc, calls } = fake({});
    expect(await createDropFlow(svc, "alice", { moduleId: "m1", title: "Week 3", takenOn: "2026-11-03" })).toEqual({ ok: true, value: { dropId: "d1" } });
    expect(calls).toEqual(["create alice m1 Week 3 2026-11-03"]);
    expect((await createDropFlow(svc, "alice", { moduleId: "", title: "x", takenOn: "2026-11-03" })).ok).toBe(false);
    expect((await createDropFlow(svc, "alice", { moduleId: "m1", title: 3, takenOn: "2026-11-03" })).ok).toBe(false);
  });

  test("a missing, empty or oversized file never reaches the service", async () => {
    const { svc, calls } = fake({});
    expect((await addDropFileFlow(svc, "alice", { dropId: "d1", file: null })).ok).toBe(false);
    expect(await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([], "a.png") })).toMatchObject({ ok: false, message: expect.stringContaining("empty") as unknown as string });
    const big = await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], "a.png") });
    expect(big).toMatchObject({ ok: false, message: expect.stringContaining("10 MB") as unknown as string });
    expect(calls).toEqual([]);
  });

  test("a pasted file must be a real picture whatever its name says", async () => {
    const { svc, calls } = fake({});
    const fakePaste = new File(["%PDF-1.7 hello"], "pasted-image-1.png", { type: "image/png" });
    expect(await addDropFileFlow(svc, "alice", { dropId: "d1", file: fakePaste, pasted: "1" })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    expect(await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([PNG], "pasted-image-1.png"), pasted: "1" })).toEqual({ ok: true, value: { duplicate: false } });
    expect(calls).toEqual(["add alice d1 pasted-image-1.png"]);
  });

  test("a duplicate picture is reported as such", async () => {
    const { svc } = fake({ duplicate: true });
    expect(await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([PNG], "a.png") })).toEqual({ ok: true, value: { duplicate: true } });
  });

  test("a failed reading is a failure with its message and the dead row is removed", async () => {
    const { svc, calls } = fake({ status: "failed", noteCode: "unreadable" });
    const r = await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([PNG], "a.png") });
    expect(r.ok).toBe(false);
    expect(calls).toEqual(["add alice d1 a.png", "remove alice u1"]);
  });

  test("a service refusal passes its student-facing message", async () => {
    const { svc } = fake("rejected");
    expect(await addDropFileFlow(svc, "alice", { dropId: "d1", file: new File([PNG], "a.png") })).toEqual({ ok: false, message: "full" });
  });

  test("pasted text needs words and stays plain text", async () => {
    const { svc, calls } = fake({});
    expect((await addDropTextFlow(svc, "alice", { dropId: "d1", text: "   " })).ok).toBe(false);
    expect((await addDropTextFlow(svc, "alice", { dropId: "d1", text: 12 })).ok).toBe(false);
    expect(calls).toEqual([]);
    expect((await addDropTextFlow(svc, "alice", { dropId: "d1", text: "Recursion notes" })).ok).toBe(true);
    expect(calls).toEqual(["add alice d1 text"]);
  });

  test("delete passes the session user and surfaces refusals", async () => {
    const { svc, calls } = fake({});
    expect((await deleteDropFlow(svc, "alice", "d1")).ok).toBe(true);
    expect(await deleteDropFlow(svc, "alice", "other")).toEqual({ ok: false, message: "gone" });
    expect((await deleteDropFlow(svc, "alice", "")).ok).toBe(false);
    expect(calls).toEqual(["delete alice d1", "delete alice other"]);
  });

  test("accepting or dismissing a topic uses the session user and reports a topic that is not theirs as gone", async () => {
    const { svc, calls } = fake({});
    expect(await decideTopicFlow(svc, "alice", { topicId: "t1", decision: "accept" })).toEqual({ ok: true, value: { dropId: "d1" } });
    expect(await decideTopicFlow(svc, "alice", { topicId: "cap", decision: "accept" })).toEqual({ ok: false, message: "5 today" });
    expect((await decideTopicFlow(svc, "alice", { topicId: "t1", decision: "dismiss" })).ok).toBe(true);
    expect((await decideTopicFlow(svc, "bob", { topicId: "other", decision: "accept" })).ok).toBe(false);
    expect((await decideTopicFlow(svc, "alice", { topicId: "", decision: "accept" })).ok).toBe(false);
    expect((await decideTopicFlow(svc, "alice", { topicId: "t1", decision: "delete" })).ok).toBe(false);
    expect(calls).toEqual(["accept alice t1", "accept alice cap", "dismiss alice t1", "accept bob other"]);
  });
});

describe("requestDropNotesFlow", () => {
  const svc = (result: Awaited<ReturnType<DropNotesService["request"]>>) => ({ request: () => Promise.resolve(result) });

  test("returns the job to watch", async () => {
    expect(await requestDropNotesFlow(svc({ ok: true, value: { jobId: "j1" } }), "u", { dropId: "d1" })).toEqual({ ok: true, value: { jobId: "j1" } });
  });

  test("a class that is not the student's reads as gone", async () => {
    const r = await requestDropNotesFlow(svc({ ok: false, error: { code: "not_found", message: "class not found" } }), "u", { dropId: "d1" });
    expect(r).toEqual({ ok: false, message: "That class is no longer here." });
  });

  test("not analysed keeps the service's wording; other failures stay generic", async () => {
    const early = await requestDropNotesFlow(svc({ ok: false, error: { code: "invalid_input", message: "this class has not been analysed yet" } }), "u", { dropId: "d1" });
    expect(early).toEqual({ ok: false, message: "this class has not been analysed yet" });
    const other = await requestDropNotesFlow(svc({ ok: false, error: { code: "ai_unavailable", message: "x" } } as never), "u", { dropId: "d1" });
    expect(other.ok).toBe(false);
  });

  test("an empty id never reaches the service", async () => {
    expect((await requestDropNotesFlow(svc({ ok: true, value: { jobId: "j" } }), "u", { dropId: "" })).ok).toBe(false);
  });
});
