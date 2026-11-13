import Link from "next/link";
import { recursionCurriculum } from "@tutorio/content";
import { HINT_COSTS, HINT_LABELS } from "./(app)/learn/[sessionId]/views/hint-text";
import { ThemeToggle } from "./(app)/_components/theme-toggle";
import { MiniCheck, type MiniCheckItem } from "./_landing/mini-check";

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

const STEPS = [
  { title: "Check", body: "A few questions find what you already know. This is a check, not a test." },
  { title: "Lesson", body: "Only the gap gets taught, building on what you already have." },
  { title: "Try", body: "You attempt first. Hints are there, one rung at a time, each with its cost stated." },
  { title: "Feedback", body: "What went wrong, why, and one small correction. Never just “wrong”." },
  { title: "New situation", body: "The idea shows up somewhere you haven't seen it. That's what proves it transferred." },
  { title: "A week later", body: "A short review. Pass it and the concept is mastered, not just practised." },
];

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
    a: "Recursion and Python foundations are fully reviewed today. You can also start a course on maths, physics, programming and more; generated courses are clearly labelled.",
  },
];

export default function Home() {
  const check = miniCheckItems();
  return (
    <main id="main" tabIndex={-1}>
      <div className="lp">
        <header className="lp-nav">
          <div className="lp-wrap lp-nav-inner">
            <Link href="/" className="lp-brand" aria-label="Tutorio home">
              <span className="lp-brand-mark" aria-hidden="true">
                T
              </span>
              Tutorio
            </Link>
            <nav className="lp-nav-links" aria-label="Primary">
              <a href="#how">How it works</a>
              <a href="#try">Try it</a>
              <a href="#mastery">Mastery</a>
              <a href="#faq">FAQ</a>
            </nav>
            <div className="lp-nav-cta">
              <ThemeToggle />
              <Link href="/sign-in" className="lp-btn lp-btn-ghost">
                Sign in
              </Link>
              <Link href="/sign-up" className="lp-btn lp-btn-primary">
                Start free
              </Link>
            </div>
          </div>
        </header>

        <section className="lp-hero lp-wrap" aria-labelledby="hero-title">
          <div className="lp-hero-copy">
            <p className="lp-eyebrow">Adaptive tutoring for programming and maths</p>
            <h1 id="hero-title" className="lp-h1">
              Know it, <em>or know you don&apos;t.</em>
            </h1>
            <p className="lp-lede">
              Tutorio checks what you already know, teaches only the gap, and calls a concept mastered only when you solve
              something new on your own, and again a week later.
            </p>
            <div className="lp-cta-row">
              <Link href="/sign-up" className="lp-btn lp-btn-primary lp-btn-big">
                Start with a 5-minute check
              </Link>
              <a href="#try" className="lp-btn lp-btn-ghost lp-btn-big">
                Try 3 questions now
              </a>
            </div>
            <p className="lp-muted">Free. No card. Recursion and Python today, more subjects in beta.</p>
          </div>

          <figure className="lp-frame" aria-label="What a practice step looks like">
            <div className="lp-frame-bar">
              <span>← Recursion</span>
              <strong>Base case</strong>
              <span className="lp-pill">Practice</span>
            </div>
            <div className="lp-frame-body">
              <div className="lp-frame-stage">
                <p className="lp-frame-q">What happens when this runs?</p>
                <pre>
                  <code>{"def count(n):\n    print(n)\n    count(n - 1)"}</code>
                </pre>
                <div className="lp-seg" aria-hidden="true">
                  <span>Guessing</span>
                  <span className="on">Fairly sure</span>
                  <span>Certain</span>
                </div>
              </div>
              <ol className="lp-frame-ladder">
                {[1, 2, 3, 4, 5].map((level) => (
                  <li key={level} className={level === 1 ? "used" : level === 5 ? "costly" : undefined}>
                    <span className="dot" aria-hidden="true">
                      {level === 1 ? "✓" : level}
                    </span>
                    <span>
                      {HINT_LABELS[level]}
                      <small>{HINT_COSTS[level]}</small>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <figcaption className="lp-muted">The real practice screen: every hint shows its cost before you use it.</figcaption>
          </figure>
        </section>

        <section id="how" className="lp-section lp-wrap" aria-labelledby="how-title">
          <p className="lp-kicker">How a session actually goes</p>
          <h2 id="how-title" className="lp-h2">
            Six steps. <em>Each one earns the next.</em>
          </h2>
          <ol className="lp-steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="lp-step-no">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="try" className="lp-section lp-wrap lp-try" aria-labelledby="try-title">
          <div>
            <p className="lp-kicker">Try it</p>
            <h2 id="try-title" className="lp-h2">
              Three real questions. <em>Your real starting point.</em>
            </h2>
            <p className="lp-lede">
              These come straight from the recursion course. Answer honestly, and use &ldquo;I don&apos;t know&rdquo;
              instead of guessing: that&apos;s how the check finds where to start.
            </p>
          </div>
          <div className="lp-card">
            <MiniCheck items={check.items} afterAll={check.afterAll} />
          </div>
        </section>

        <section id="mastery" className="lp-section lp-wrap lp-split" aria-labelledby="mastery-title">
          <div>
            <p className="lp-kicker">Mastery, earned</p>
            <h2 id="mastery-title" className="lp-h2">
              Progress you can <em>point to.</em>
            </h2>
            <p className="lp-lede">
              Every level comes with the answers behind it. Your streak counts days you solved something on your own.
              Milestones need real mastery. Strength fades if you stop, so reviews arrive right before you&apos;d forget.
            </p>
            <ul className="lp-checks">
              <li>No points for clicking, no streaks for logging in</li>
              <li>Hints are visible and have a stated cost</li>
              <li>Rules decide mastery from your answers; the AI only teaches</li>
            </ul>
          </div>
          <div className="lp-card lp-evidence" aria-label="Example mastery update">
            <p className="lp-kicker">Mastery update · Base case</p>
            <ol className="lp-ladder" aria-label="Mastery ladder">
              <li className="reached">Introduced</li>
              <li className="reached">Developing</li>
              <li className="reached current">Proficient</li>
              <li>Mastered</li>
            </ol>
            <div className="lp-strength">
              <span>Strength</span>
              <strong>Strong · 74%</strong>
            </div>
            <div className="lp-meter" aria-hidden="true">
              <span style={{ width: "74%" }} />
            </div>
            <p>
              <strong>Based on:</strong> 2 correct answers without hints, one in a new situation.
            </p>
            <p>
              <strong>Still to show:</strong> a correct answer without hints in a review, 7 days from now.
            </p>
            <ul className="lp-badges">
              <li className="earned">★ First concept proficient</li>
              <li className="earned">★ 3-day streak</li>
              <li>☆ Remembered a week later</li>
            </ul>
          </div>
        </section>

        <section className="lp-section lp-wrap lp-honest" aria-labelledby="honest-title">
          <h2 id="honest-title" className="lp-h2">
            What Tutorio <em>isn&apos;t.</em>
          </h2>
          <ul className="lp-grid">
            <li>
              <h3>Not an answer machine</h3>
              <p>The tutor asks guiding questions. Full solutions are the last rung, and they pause your level.</p>
            </li>
            <li>
              <h3>Not a vibe check</h3>
              <p>&ldquo;Proficient&rdquo; means specific answers, listed on screen, not a feeling or time spent.</p>
            </li>
            <li>
              <h3>Not one-size-fits-all</h3>
              <p>Questions are aimed at the level you&apos;re likely, but not certain, to get right.</p>
            </li>
          </ul>
        </section>

        <section id="faq" className="lp-section lp-wrap" aria-labelledby="faq-title">
          <h2 id="faq-title" className="lp-h2">
            Questions
          </h2>
          <div className="lp-faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="lp-final" aria-labelledby="final-title">
          <div className="lp-wrap">
            <h2 id="final-title" className="lp-h2">
              Find out what you <em>actually</em> know.
            </h2>
            <Link href="/sign-up" className="lp-btn lp-btn-light lp-btn-big">
              Start with a 5-minute check
            </Link>
          </div>
        </section>

        <footer className="lp-footer lp-wrap">
          <span>© Tutorio</span>
          <nav aria-label="Footer">
            <Link href="/sign-in">Sign in</Link>
            <Link href="/sign-up">Create account</Link>
            <a href="#faq">FAQ</a>
          </nav>
        </footer>
      </div>
    </main>
  );
}
