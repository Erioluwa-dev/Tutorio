import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DropItem } from "./drop-item";
import { dropStatusLabel } from "./drop-format";
import { DropSummaryView } from "./drop-summary";
import { DropTopic } from "./drop-topic";
import type { DropQueue, DropSummary } from "@tutorio/learning";

const noop = () => Promise.resolve({ error: null });

describe("class state label", () => {
  test("a class with nothing readable says it needs files, whatever its status", () => {
    expect(dropStatusLabel("processing", true)).toBe("Needs files");
    expect(dropStatusLabel("ready", true)).toBe("Needs files");
    expect(dropStatusLabel("processing", false)).toBe("Processing");
    expect(dropStatusLabel("ready", false)).toBe("Ready");
  });

  test("the list item shows it and links its title to the class page", () => {
    const html = renderToStaticMarkup(<DropItem title="Week 3" takenOn="2026-11-03" fileCount={0} status="processing" needsFiles href="/semester/m1/drops/d1" deleteAction={noop} />);
    expect(html).toContain("Needs files");
    expect(html).not.toContain("Processing");
    expect(html).toContain('<a href="/semester/m1/drops/d1">Week 3</a>');
  });
});

describe("extra topic", () => {
  const render = (status: "proposed" | "accepted" | "dismissed") =>
    renderToStaticMarkup(<DropTopic name="Graphs" description="Nodes and edges." passageCount={2} status={status} accept={noop} dismiss={noop} />);

  test("a proposed topic has labelled Accept and Dismiss buttons", () => {
    const html = render("proposed");
    expect(html).toContain("Graphs");
    expect(html).toContain("2 passages");
    expect(html).toContain('aria-label="Accept Graphs"');
    expect(html).toContain('aria-label="Dismiss Graphs"');
  });

  test("a decided topic shows its outcome and no buttons", () => {
    const html = render("accepted");
    expect(html).toContain("Added to your topics");
    expect(html).not.toContain("<button");
    expect(render("dismissed")).toContain("Dismissed");
  });

  test("an accepted topic shows its study control; a proposed or dismissed one never does", () => {
    const withStudy = (status: "proposed" | "accepted" | "dismissed") =>
      renderToStaticMarkup(<DropTopic name="Graphs" description="Nodes and edges." passageCount={2} status={status} study={<button type="button">Study this topic</button>} accept={noop} dismiss={noop} />);
    expect(withStudy("accepted")).toContain("Study this topic");
    expect(withStudy("proposed")).not.toContain("Study this topic");
    expect(withStudy("dismissed")).not.toContain("Study this topic");
  });
});

describe("class page body", () => {
  const base = {
    drop: { id: "d1", moduleId: "m1", title: "Week 3", takenOn: "2026-11-03", status: "ready" as const, fileCount: 1, needsFiles: false, createdAt: "2026-11-03T00:00:00.000Z" },
    files: [{ id: "u1", fileName: "board.png", status: "ready" as const }],
    analysed: true,
    covered: [{ conceptId: "c1", name: "Trees", chunkCount: 3 }],
    assumed: [{ conceptId: "c0", name: "Recursion" }],
    topics: [{ id: "t1", name: "Graphs", description: "Nodes and edges.", status: "proposed" as const, conceptId: null, passageCount: 2 }],
  };
  const render = (summary: DropSummary, queue: DropQueue | null = null) => renderToStaticMarkup(<DropSummaryView summary={summary} queue={queue} start={({ name, overlay }) => <button type="button">Start {name}{overlay ? " (own)" : ""}</button>} backHref="/semester/m1" accept={() => noop} dismiss={() => noop} study={({ name }) => <button type="button">Study {name}</button>} />);

  test("the notes slot shows under the files once the class has files, analysed or not", () => {
    expect(render(base).includes("Class notes")).toBe(false);
    const withNotes = (summary: DropSummary) => renderToStaticMarkup(<DropSummaryView summary={summary} queue={null} start={() => null} backHref="/semester/m1" accept={() => noop} dismiss={() => noop} study={() => null} notes={<button type="button">Make class notes</button>} />);
    expect(withNotes(base)).toContain("Make class notes");
    expect(withNotes({ ...base, analysed: false })).toContain("Make class notes");
    expect(withNotes({ ...base, drop: { ...base.drop, needsFiles: true } })).not.toContain("Make class notes");
  });

  test("an analysed class shows its header and the three sections", () => {
    const html = render(base);
    expect(html).toContain("<h1>Week 3</h1>");
    expect(html).toContain("Tue, 3 Nov 2026");
    expect(html).toContain("board.png");
    expect(html).toContain("What this class covered");
    expect(html).toContain("Trees");
    expect(html).toContain("Worth revising first");
    expect(html).toContain("Recursion");
    expect(html).toContain("Extra topics from your class");
    expect(html).toContain('aria-label="Accept Graphs"');
    expect(html).not.toContain("Not analysed yet");
  });

  test("only an accepted topic with its private concept gets a study control", () => {
    const [topic] = base.topics;
    if (topic === undefined) throw new Error("expected a topic");
    const html = render({ ...base, topics: [{ ...topic, status: "accepted", conceptId: "ovl-c1" }, { ...topic, id: "t2", name: "Sets", conceptId: null }] });
    expect(html).toContain("Study Graphs");
    expect(html).not.toContain("Study Sets");
  });

  test("an unanalysed class says so as a status and shows no sections", () => {
    const html = render({ ...base, analysed: false, covered: [], assumed: [], topics: [] });
    expect(html).toMatch(/<p role="status"[^>]*>\s*Not analysed yet/);
    expect(html).not.toContain("What this class covered");
  });

  test("a class with no readable files says it needs files", () => {
    const html = render({ ...base, drop: { ...base.drop, status: "processing", fileCount: 0, needsFiles: true }, files: [], analysed: false });
    expect(html).toContain("Needs files");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Processing");
  });

  const item = (conceptId: string, name: string, over: Partial<DropQueue["items"][number]> = {}): DropQueue["items"][number] =>
    ({ conceptId, name, kind: "shared", reason: "covered", state: "UNKNOWN", done: false, ...over });

  test("Learn this class lists the queue with reasons and a done tick, and one Start for the next item (CD-006)", () => {
    const items = [item("c0", "Recursion", { reason: "revise_first", done: true, state: "PROFICIENT" }), item("c1", "Trees"), item("x1", "Graphs", { kind: "overlay", reason: "extra" })];
    const html = render(base, { items, next: items[1] ?? null, finished: false });
    expect(html).toContain("Learn this class");
    expect(html).toMatch(/<p class="muted" role="status">1 of 3 done\./);
    expect(html).toContain("Revise first");
    expect(html).toContain("Covered in class");
    expect(html).toContain("Extra topic");
    expect(html).toContain("(done)");
    expect(html).toContain('class="is-next"');
    expect(html.match(/Start Trees/g)).toHaveLength(1);
    expect(html).not.toContain("Start Graphs");
  });

  test("the Start button targets an overlay session when the next item is an extra topic", () => {
    const next = item("x1", "Graphs", { kind: "overlay", reason: "extra" });
    expect(render(base, { items: [next], next, finished: false })).toContain("Start Graphs (own)");
  });

  test("a finished queue says so and has no Start; an empty one explains itself", () => {
    const done = item("c1", "Trees", { done: true, state: "MASTERED" });
    const finished = render(base, { items: [done], next: null, finished: true });
    expect(finished).toContain("You have worked through this class.");
    expect(finished).not.toContain("Start Trees");
    const empty = render(base, { items: [], next: null, finished: false });
    expect(empty).toMatch(/<p role="status" class="muted">\s*Nothing to study from this class yet/);
  });

  test("no queue section on an unanalysed class", () => {
    expect(render({ ...base, analysed: false, covered: [], assumed: [], topics: [] }, { items: [item("c1", "Trees")], next: null, finished: false })).not.toContain("Learn this class");
  });
});
