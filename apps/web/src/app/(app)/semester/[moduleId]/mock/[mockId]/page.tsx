import { getAuth, getDb, getMocks } from "@/lib/server";
import { getMock, getMockAttempt, getModuleForUser, getPracticeItem } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { MockLive } from "../live";
import { StartStudyButton } from "../start-study";
import "../mock.css";

export default async function MockPage({ params, searchParams }: { params: Promise<{ moduleId: string; mockId: string }>; searchParams: Promise<{ q?: string; error?: string; review?: string }> }) {
  const { moduleId, mockId } = await params;
  const query = await searchParams;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const stored = await getMock(getDb(), session.user.id, mockId);
  if (!stored || stored.exam.moduleId !== moduleId) redirect("/semester");
  const module = await getModuleForUser(getDb(), session.user.id, moduleId);
  const moduleUrl = `/semester/${encodeURIComponent(moduleId)}/mock`;
  if (stored.exam.status === "submitted") {
    const results = await getMocks().results(session.user.id, mockId);
    if (!results.ok) return <div className="mock-results"><section className="panel"><h1>{results.error.code === "invalid_action" ? "Mock submitted" : "Mock results unavailable"}</h1><p>{results.error.message}</p><a className="btn btn-secondary" href={`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`}>Refresh results</a></section></div>;
    const result = results.value;
    const missedItems = query.review === "missed" ? (await Promise.all(stored.items.map(async (saved) => {
      const answered = Boolean(saved.response?.trim());
      const attempt = answered ? await getMockAttempt(getDb(), mockId, saved.position) : null;
      if (attempt?.outcome === "correct" || (answered && !attempt)) return null;
      const question = await getPracticeItem(getDb(), session.user.id, saved.questionId);
      if (!question) return null;
      return { position: saved.position, prompt: question.ownPrompt, response: saved.response, outcome: attempt?.outcome ?? "unanswered", expected: question.keyStatus === "verified" ? question.question.expected_answer : undefined };
    }))).filter((item): item is NonNullable<typeof item> => item !== null) : [];
    const leadTopic = result.plan.topics[0] ?? result.readiness.concepts[0];
    return <div className="mock-results">
      <p className="mock-result-header"><Link className="btn btn-secondary" href={moduleUrl} aria-label="Back to mock exams">‹</Link> <span>{module?.code ? `${module.code} · ` : ""}Mock CBT · {stored.exam.itemCount} questions · {Math.round(stored.exam.durationSec / 60)} min</span></p>
      <section className="mock-result-card"><p className="highlight-kicker">Mock exam finished</p><h1>{result.score} / {result.maxScore} <span>{result.percentage}%</span></h1><p>Built from verified past questions in your module. Finished in {result.timeUsedSec < 60 ? "under a minute" : `${String(Math.floor(result.timeUsedSec / 60))} min`}.</p><p>Overall readiness: {Math.round(result.readiness.overall * 100)}%</p></section>
      <section aria-labelledby="mock-readiness-heading"><h2 id="mock-readiness-heading">Readiness by topic</h2><ul className="mock-results-topics">{result.readiness.concepts.map((topic) => <li key={topic.conceptId}><span>{topic.label}</span><div className="mock-progress" role="meter" aria-label={`${topic.label} readiness`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(topic.readiness * 100)}><span style={{ width: `${String(Math.round(topic.readiness * 100))}%` }} /></div><strong>{Math.round(topic.readiness * 100)}%</strong></li>)}</ul></section>
      <section className="mock-plan"><h2>Your plan for the next {result.plan.anotherMockInDays} days</h2><ol>{result.plan.topics.map((topic) => <li key={topic.conceptId}><strong>{topic.label}</strong>: {topic.sessions} short {topic.sessions === 1 ? "session" : "sessions"}</li>)}</ol><p>Try another mock in {result.plan.anotherMockInDays} days.</p>{leadTopic && <StartStudyButton moduleId={moduleId} conceptId={leadTopic.conceptId} label={`Start with ${leadTopic.label}`} />}</section>
            {query.review === "missed" && <section aria-labelledby="missed-heading"><h2 id="missed-heading">Review missed answers</h2>{missedItems.length ? <ol>{missedItems.map((item) => <li key={item.position} className="mock-question"><p>Question {item.position} · {item.outcome.replaceAll("_", " ")}</p><h3>{item.prompt}</h3>{item.response?.trim() && <p>Your answer: {item.response}</p>}{item.expected !== undefined && <p>Verified answer: {typeof item.expected === "string" ? item.expected : JSON.stringify(item.expected)}</p>}</li>)}</ol> : <p>No missed, marked answers are available to review for this mock.</p>}</section>}
      <nav className="mock-result-actions" aria-label="Result actions"><a className="btn btn-secondary" href={`?review=missed` }>Review missed</a><Link className="btn btn-secondary" href="/semester/exams">All exams</Link></nav>
      {query.error && <p role="alert" className="mock-error">{query.error}</p>}
    </div>;
  }
  const view = await getMocks().view(session.user.id, mockId);
  if (!view.ok) {
    const latest = await getMock(getDb(), session.user.id, mockId);
    if (latest?.exam.status === "submitted") redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(mockId)}`);
    return <div className="mock-results"><section className="panel danger"><h1>Mock unavailable</h1><p role="alert">{query.error ?? view.error.message}</p><Link className="btn btn-secondary" href={moduleUrl}>Back to mocks</Link></section></div>;
  }
  const { exam, items } = view.value;
  const requestedPosition = Number(query.q);
  const position = Math.max(1, Math.min(items.length, Number.isInteger(requestedPosition) ? requestedPosition : 1));
  return <MockLive moduleId={moduleId} mockId={mockId} remainingMs={Math.max(0, exam.deadlineAt.getTime() - Date.now())} items={items} moduleCode={module?.code ?? null} initialPosition={position} />;
}
