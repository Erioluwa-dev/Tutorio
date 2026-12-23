import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AddClassSheet } from "./add-class-sheet";
import { localToday, runQueue, summary, STEP_FAILED, type DropStep, type QueueItem } from "./add-class-queue";
import { DropItem } from "./drop-item";
import { classDate } from "./drop-format";

const ok = (duplicate = false): DropStep => ({ ok: true, duplicate, dropId: null });
const item = (key: string, over: Partial<QueueItem> = {}): QueueItem => ({ key, label: key, file: new File(["x"], `${key}.png`), pasted: false, status: "waiting", message: null, ...over });

describe("add a class sheet", () => {
  const html = renderToStaticMarkup(<AddClassSheet today="2026-11-03" maxFiles={30} actions={{ create: () => Promise.resolve(ok()), addFile: () => Promise.resolve(ok()), addText: () => Promise.resolve(ok()) }} />);

  test("has labelled title, date and notes fields and a dialog with a heading", () => {
    expect(html).toMatch(/<label for="[^"]+">Title<\/label><input id="[^"]+"/);
    expect(html).toContain('type="date"');
    expect(html).toContain('value="2026-11-03"');
    expect(html).toMatch(/<label for="[^"]+">Or paste your notes<\/label><textarea/);
    expect(html).toContain("aria-labelledby=");
    expect(html).toContain("<h2");
  });

  test("the drop zone is keyboard reachable, named, and has a real button for choosing pictures", () => {
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-label="Pictures: drop them here, paste a copied picture, or choose from your device"');
    expect(html).toMatch(/<button type="button" class="btn btn-secondary"[^>]*>Choose pictures<\/button>/);
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple/);
  });

  test("progress is announced as a status", () => {
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });
});

describe("class list item", () => {
  test("shows title, day, file count and status, with a labelled delete", () => {
    const html = renderToStaticMarkup(<DropItem title="Week 3" takenOn="2026-11-03" fileCount={1} status="processing" deleteAction={() => Promise.resolve({ error: null })} />);
    expect(html).toContain("Week 3");
    expect(html).toContain("Tue, 3 Nov 2026");
    expect(html).toContain("1 file");
    expect(html).toContain("Processing");
    expect(html).toContain('aria-label="Delete Week 3"');
  });

  test("a bad date is shown as it came", () => {
    expect(classDate("nope")).toBe("nope");
  });
});

describe("sending a class's files", () => {
  test("goes strictly one at a time, in order, and marks each result", async () => {
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const steps = {
      addFile: async (_d: string, form: FormData): Promise<DropStep> => {
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        order.push((form.get("file") as File).name);
        active -= 1;
        return ok(order.length === 2);
      },
      addText: (): Promise<DropStep> => Promise.resolve({ ok: false, error: "empty" }),
    };
    const seen: Record<string, string> = {};
    await runQueue("d1", [item("a"), item("b"), { key: "n", label: "n", text: "notes", pasted: false, status: "waiting", message: null }], steps, (k, p) => {
      if (p.status !== undefined && p.status !== "reading") seen[k] = p.status;
    });
    expect(peak).toBe(1);
    expect(order).toEqual(["a.png", "b.png"]);
    expect(seen).toEqual({ a: "done", b: "duplicate", n: "failed" });
  });

  test("a failure carries the message, does not stop the rest, and a thrown request becomes a plain retry message", async () => {
    const steps = {
      addFile: (_d: string, form: FormData): Promise<DropStep> => {
        const name = (form.get("file") as File).name;
        if (name === "a.png") return Promise.resolve({ ok: false, error: "too big" });
        if (name === "b.png") return Promise.reject(new Error("offline"));
        return Promise.resolve(ok());
      },
      addText: (): Promise<DropStep> => Promise.resolve(ok()),
    };
    const result: Record<string, Partial<QueueItem>> = {};
    await runQueue("d1", [item("a"), item("b"), item("c")], steps, (k, p) => {
      if (p.status !== "reading") result[k] = p;
    });
    expect(result.a).toEqual({ status: "failed", message: "too big" });
    expect(result.b).toEqual({ status: "failed", message: STEP_FAILED });
    expect(result.c?.status).toBe("done");
  });

  test("a retry sends the same drop id and the pasted flag", async () => {
    const sent: string[] = [];
    const steps = { addFile: (d: string, form: FormData): Promise<DropStep> => { sent.push(`${d} ${form.get("pasted") === "1" ? "1" : "0"}`); return Promise.resolve(ok()); }, addText: (): Promise<DropStep> => Promise.resolve(ok()) };
    await runQueue("d9", [item("p", { pasted: true, status: "failed", message: "x" })], steps, () => undefined);
    expect(sent).toEqual(["d9 1"]);
  });

  test("summary counts finished, failed and running", () => {
    expect(summary([item("a", { status: "done" }), item("b", { status: "duplicate" }), item("c", { status: "failed" }), item("d", { status: "reading" })])).toEqual({ total: 4, finished: 2, failed: 1, running: true });
  });

  test("today is the local calendar day with zero padding", () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});
