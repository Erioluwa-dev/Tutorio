import { describe, expect, test } from "bun:test";
import type { WorkingPhotoErrorCode, WorkingPhotoResult, WorkingPhotoService } from "@tutorio/learning";
import { mergeWorking } from "./working-photo-text";
import { workingPhotoFlow, type WorkingPhotoResponse } from "./working-photo";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fakePhotos(result: WorkingPhotoResult | "throw") {
  const calls: { userId: string; sessionId: string; size: number }[] = [];
  const photos: WorkingPhotoService = {
    transcribeWorkingPhoto: (userId: string, sessionId: string, bytes: Uint8Array) => {
      calls.push({ userId, sessionId, size: bytes.length });
      return result === "throw" ? Promise.reject(new Error("INTERNAL secret detail")) : Promise.resolve(result);
    },
  };
  return { photos, calls };
}

const signedIn = (id: string) => () => Promise.resolve({ user: { id } });
const signedOut = () => Promise.resolve(null);

function req(file: unknown, headers: Record<string, string> = {}): Pick<Request, "headers" | "formData"> {
  const form = new FormData();
  if (file instanceof Uint8Array) form.append("photo", new File([file.buffer as ArrayBuffer], "x.png", { type: "image/png" }));
  return { headers: new Headers(headers), formData: () => Promise.resolve(form) };
}

async function json(res: Response): Promise<WorkingPhotoResponse> {
  return (await res.json()) as WorkingPhotoResponse;
}

const ok: WorkingPhotoResult = { ok: true, value: { lines: ["x = 1"], legible: true } };
const err = (code: WorkingPhotoErrorCode): WorkingPhotoResult => ({ ok: false, error: { code, message: `friendly ${code}` } });

describe("working photo route flow", () => {
  test("signed-out requests get 401 and nothing reaches the service", async () => {
    const f = fakePhotos(ok);
    const res = await workingPhotoFlow({ photos: f.photos, getSession: signedOut }, "s1", req(PNG));
    expect(res.status).toBe(401);
    expect(f.calls).toEqual([]);
  });

  test("the user id comes from the session, never from the request", async () => {
    const f = fakePhotos(ok);
    const form = new FormData();
    form.append("photo", new File([PNG], "x.png"));
    form.append("userId", "mallory");
    const res = await workingPhotoFlow({ photos: f.photos, getSession: signedIn("alice") }, "s1", { headers: new Headers(), formData: () => Promise.resolve(form) });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ lines: ["x = 1"], legible: true });
    expect(f.calls).toEqual([{ userId: "alice", sessionId: "s1", size: PNG.length }]);
  });

  test("an oversized declared body, a missing file and a bad id are refused before the service", async () => {
    const f = fakePhotos(ok);
    const deps = { photos: f.photos, getSession: signedIn("alice") };
    expect((await workingPhotoFlow(deps, "s1", req(PNG, { "content-length": String(11 * 1024 * 1024) }))).status).toBe(413);
    expect((await workingPhotoFlow(deps, "s1", req(null))).status).toBe(400);
    expect((await workingPhotoFlow(deps, "   ", req(PNG))).status).toBe(404);
    expect(f.calls).toEqual([]);
  });

  test("service rejections map to statuses with the friendly message", async () => {
    const cases: [WorkingPhotoErrorCode, number][] = [
      ["not_found", 404],
      ["unsupported_type", 415],
      ["too_large", 413],
      ["daily_limit", 429],
      ["unavailable", 503],
    ];
    for (const [code, status] of cases) {
      const res = await workingPhotoFlow({ photos: fakePhotos(err(code)).photos, getSession: signedIn("alice") }, "s1", req(PNG));
      expect(res.status).toBe(status);
      expect(await json(res)).toEqual({ error: `friendly ${code}` });
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("an illegible photo is a 200 with a friendly message and no lines", async () => {
    const res = await workingPhotoFlow(
      { photos: fakePhotos({ ok: true, value: { lines: [], legible: false } }).photos, getSession: signedIn("alice") },
      "s1",
      req(PNG),
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ lines: [], legible: false, message: expect.stringContaining("could not read") as unknown as string });
  });

  test("an unexpected failure never leaks internals", async () => {
    const res = await workingPhotoFlow({ photos: fakePhotos("throw").photos, getSession: signedIn("alice") }, "s1", req(PNG));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await json(res))).not.toContain("INTERNAL");
  });
});

describe("merging a transcript into the working field", () => {
  test("fills an empty field, appends to existing text, and respects the length limit", () => {
    expect(mergeWorking("", ["a", "b"], 100)).toBe("a\nb");
    expect(mergeWorking("x = 1\n", ["y = 2"], 100)).toBe("x = 1\ny = 2");
    expect(mergeWorking("", ["abcdef"], 3)).toBe("abc");
  });
});
