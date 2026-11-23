import Link from "next/link";
import { recursionCurriculum } from "@tutorio/content";
import { AI_SIGNUP_TEXT } from "@tutorio/core";
import { ThemeToggle } from "./(app)/_components/theme-toggle";
import { MiniCheck, type MiniCheckItem } from "./_landing/mini-check";
import "./_landing/landing.css";

// One question per early concept, in curriculum order, so the result can name a real starting point.
const MINI_CHECK_IDS = ["fn-none-2", "cs-order-1", "bc-missing-1"] as const;

function miniCheckItems(): { items: MiniCheckItem[]; afterAll: string } {
  const c = recursionCurriculum;
  const name = (id: string): string => c.concepts.find((k) => k.id === id)?.name ?? id;
  const items: MiniCheckItem[] = [];
  let lastConcept: string | undefined;
  for (const id of MINI_CHECK_IDS) {
    const q = c.questions.find((x) => x.id === id);
    const concept = q?.concept_ids[0];
    if (q?.options === undefined || q.expected_answer === undefined || concept === undefined) continue;
    items.push({ id: q.id, conceptName: name(concept), prompt: q.prompt, options: q.options, answer: q.expected_answer });
    lastConcept = concept;
  }
  const lastIndex = c.concepts.findIndex((k) => k.id === lastConcept);
  return { items, afterAll: c.concepts[lastIndex + 1]?.name ?? "the deeper material" };
}

const FAQ = [
  {
    q: "What does “mastered” actually mean here?",
    a: "Two correct answers without hints, one of them in a situation you hadn't seen, and then another correct answer at least a week later. Rules decide this from your answers; the AI never awards it.",
  },
  {
    q: "Is it gamified?",
    a: "Yes, but only with things you earn by learning. Your streak counts days with a real solo answer, not logins. Milestones need real mastery. No points for clicking.",
  },
  {
    q: "Why can't I just see the answer?",
    a: "You can: it's the last rung of the hint ladder. It's recorded, and your level pauses until you solve a fresh one yourself. Trying first is how the idea sticks.",
  },
  {
    q: "What can I learn?",
    a: "The UNILAG Computer Science 100 level first-semester courses are listed today, and you can add your own notes to each. Recursion and Python foundations are fully reviewed; you can also start a course on maths, physics, programming and more, and generated courses are clearly labelled.",
  },
];

// Three things the product does today. Nothing here may promise a feature that is not built (docs/13 rule 2).
const VALUES = [
  {
    title: "Your semester in one place",
    body: "Pick your courses and add your own notes to each one.",
    tone: "blue",
    icon: ["M4 5h16v14H4z", "M4 10h16", "M9 5v14"],
  },
  {
    title: "Only the gap gets taught",
    body: "A short check finds what you know first. Hints come one step at a time.",
    tone: "amber",
    icon: ["M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M12 9v4l2 2"],
  },
  {
    title: "Mastery you earn",
    body: "Rules decide it from your answers, and a review a week later confirms it.",
    tone: "green",
    icon: ["m5 12 5 5 9-10"],
  },
] as const;

export default function Home() {
  const check = miniCheckItems();
  return (
    <main id="main" tabIndex={-1}>
      <div className="lp">
        <header className="lp-nav lp-wrap">
          <Link href="/" className="lp-brand" aria-label="Tutorio home">
            Tutorio
          </Link>
          <ThemeToggle />
          <Link href="/sign-in" className="btn btn-secondary btn-sm">
            Sign in
          </Link>
        </header>

        <section className="lp-hero highlight-card lp-wrap" aria-labelledby="hero-title">
          <span className="mint-badge">For UNILAG Computer Science 100L</span>
          <h1 id="hero-title">Pass your semester, one topic at a time.</h1>
          <p className="lp-lede">
            Tutorio checks what you already know, teaches only the gap, and calls a topic mastered only when you can do it
            on your own, and again a week later.
          </p>
          <div className="lp-cta">
            <Link href="/sign-up" className="btn btn-accent">
              Get started free
            </Link>
            <a href="#try" className="btn btn-secondary">
              Try 3 questions first
            </a>
          </div>
        </section>

        <ul className="lp-values lp-wrap" aria-label="What Tutorio does">
          {VALUES.map((v) => (
            <li key={v.title}>
              <span className={`lp-value-icon ${v.tone}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {v.icon.map((d) => (
                    <path key={d} d={d} />
                  ))}
                </svg>
              </span>
              <div>
                <h2>{v.title}</h2>
                <p>{v.body}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="lp-ai-line lp-wrap">{AI_SIGNUP_TEXT}</p>

        <section id="try" className="lp-section lp-wrap lp-try" aria-labelledby="try-title">
          <div>
            <p className="lp-kicker">Try it</p>
            <h2 id="try-title">Three real questions. Your real starting point.</h2>
            <p className="lp-muted">
              These come straight from the recursion course. Answer honestly, and use &ldquo;I don&apos;t know&rdquo;
              instead of guessing: that&apos;s how the check finds where to start.
            </p>
          </div>
          <div className="lp-card">
            <MiniCheck items={check.items} afterAll={check.afterAll} />
          </div>
        </section>

        <section id="faq" className="lp-section lp-wrap" aria-labelledby="faq-title">
          <h2 id="faq-title">Questions</h2>
          <div className="lp-faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <footer className="lp-footer lp-wrap">
          <span>© Tutorio</span>
          <div className="lp-footer-actions">
            <Link href="/sign-up" className="btn btn-primary btn-sm">
              Get started free
            </Link>
            <Link href="/sign-in" className="btn btn-secondary btn-sm">
              Sign in
            </Link>
          </div>
        </footer>
      </div>
    </main>
  );
}
