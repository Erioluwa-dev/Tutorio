import { getAuth, getDb, getMocks } from "@/lib/server";
import { getMock } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { saveMockAnswerAction, submitMockAction, toggleMockFlagAction } from "../actions";
import { MockCountdown } from "../countdown";

export default async function MockPage({
  params,
  searchParams,
}: {
  params: Promise<{ moduleId: string; mockId: string }>;
  searchParams: Promise<{ q?: string; error?: string }>;
}) {
  const { moduleId, mockId } = await params;
  const query = await searchParams;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const stored = await getMock(getDb(), session.user.id, mockId);
  if (!stored || stored.exam.moduleId !== moduleId) redirect("/semester");

  const results = await getMocks().results(session.user.id, mockId);
  if (stored.exam.status === "submitted") {
    if (!results.ok) {
      if (results.error.code !== "invalid_action") {
        return (
          <div className="wide-page">
            <section className="panel danger">
              <h1>Mock results unavailable</h1>
              <p>{results.error.message}</p>
            </section>
          </div>
        );
      }
      return (
        <div className="wide-page">
          <section className="panel">
            <h1>Mock submitted</h1>
            <p>Your saved answers are being marked. Results will appear here when marking is complete.</p>
            <a className="btn btn-secondary" href={`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`}>
              Refresh results
            </a>
          </section>
        </div>
      );
    }

    const result = results.value;
    return (
      <div className="wide-page">
        <h1>Mock results</h1>
        <section className="panel">
          <p><strong>{result.score} / {result.maxScore} ({result.percentage}%)</strong></p>
          <p>Time used: {Math.floor(result.timeUsedSec / 60)} min {result.timeUsedSec % 60} sec</p>
        </section>
        <section className="panel">
          <h2>Readiness by topic</h2>
          <ul>
            {result.readiness.concepts.map((concept) => (
              <li key={concept.conceptId}>{concept.label}: {Math.round(concept.readiness * 100)}%</li>
            ))}
          </ul>
          <p>Overall readiness: {Math.round(result.readiness.overall * 100)}%</p>
        </section>
        <section className="panel">
          <h2>Study plan</h2>
          <ul>
            {result.plan.topics.map((topic) => (
              <li key={topic.conceptId}>{topic.label}: {topic.sessions} suggested study sessions</li>
            ))}
          </ul>
          <p>Try another mock in {result.plan.anotherMockInDays} days.</p>
        </section>
        <p><a className="btn btn-secondary" href={`/semester/${encodeURIComponent(moduleId)}/mock`}>Back to mock exams</a></p>
      </div>
    );
  }

  const view = await getMocks().view(session.user.id, mockId);
  if (!view.ok) {
    const refreshedResults = await getMocks().results(session.user.id, mockId);
    if (refreshedResults.ok) redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`);

    const latest = await getMock(getDb(), session.user.id, mockId);
    if (latest?.exam.status === "submitted") {
      return (
        <div className="wide-page">
          <section className="panel">
            <h1>Mock submitted</h1>
            <p>Your saved answers are being marked. Results will appear here when marking is complete.</p>
            <a className="btn btn-secondary" href={`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`}>
              Refresh results
            </a>
          </section>
        </div>
      );
    }
    return (
      <div className="wide-page">
        <section className="panel danger">
          <h1>Mock unavailable</h1>
          <p role="alert">{query.error ?? view.error.message}</p>
          <a className="btn btn-secondary" href={`/semester/${encodeURIComponent(moduleId)}/mock`}>Back to mocks</a>
        </section>
      </div>
    );
  }

  const { exam, items } = view.value;
  const position = Math.max(1, Math.min(items.length, Number(query.q) || 1));
  const current = items.find((item) => item.position === position) ?? items[0];
  if (!current) {
    return (
      <div className="wide-page">
        <section className="panel danger">
          <h1>Mock unavailable</h1>
          <p>No questions remain available for this mock.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="wide-page">
      <header style={{ display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
        <div>
          <p><a className="btn btn-quiet" href={`/semester/${encodeURIComponent(moduleId)}/mock`}>Exit to mock page</a></p>
          <h1>Mock exam</h1>
          <p>Question {position} of {exam.itemCount}</p>
        </div>
        <MockCountdown deadline={exam.deadlineAt.toISOString()} />
      </header>
      {query.error && <p role="alert">{query.error}</p>}
      <nav aria-label="Question list" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
        {items.map((item) => (
          <a
            key={item.position}
            aria-current={item.position === position ? "page" : undefined}
            className="btn btn-secondary"
            href={`?q=${String(item.position)}`}
          >
            {item.position}{item.unavailable ? " !" : ""}{item.flagged ? " ⚑" : ""}{item.response?.trim() ? " ✓" : ""}
          </a>
        ))}
      </nav>
      <article className="panel">
        <p>Question {position} · {current.marks} marks</p>
        {current.stem && <p style={{ whiteSpace: "pre-wrap" }}>{current.stem}</p>}
        <h2 style={{ whiteSpace: "pre-wrap" }}>{current.prompt}</h2>
        {!current.unavailable && (
          <form action={saveMockAnswerAction.bind(null, moduleId, mockId, current.position)}>
            {current.answerType === "multiple_choice" && current.options ? (
              <fieldset>
                <legend>Select one answer</legend>
                {current.options.map((option) => (
                  <label key={option.id} style={{ display: "flex", gap: "0.75rem", marginBlock: "0.75rem" }}>
                    <input type="radio" name="response" value={option.id} defaultChecked={current.response === option.id} />
                    <span>{option.id}. {option.text}</span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <label>
                Your answer
                <textarea
                  name="response"
                  maxLength={4000}
                  rows={6}
                  defaultValue={current.response ?? ""}
                  style={{ display: "block", width: "100%", marginTop: "0.5rem" }}
                />
              </label>
            )}
            <button className="btn btn-primary" type="submit">Save answer</button>
          </form>
        )}
        {!current.unavailable && (
          <form action={toggleMockFlagAction.bind(null, moduleId, mockId, current.position, !current.flagged)}>
            <button className="btn btn-secondary" type="submit">
              {current.flagged ? "Remove flag" : "Flag for review"}
            </button>
          </form>
        )}
      </article>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
        <a className="btn btn-secondary" href={`?q=${String(Math.max(1, position - 1))}`}>Previous</a>
        <a className="btn btn-secondary" href={`?q=${String(Math.min(items.length, position + 1))}`}>Next</a>
        <form action={submitMockAction.bind(null, moduleId, mockId)}>
          <button className="btn btn-primary" type="submit">Submit mock</button>
        </form>
      </div>
      <p>Your answers are saved only when you select Save answer. Results appear after submission; no feedback is shown during the exam.</p>
    </div>
  );
}
