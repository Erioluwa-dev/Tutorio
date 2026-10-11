import Link from "next/link";

export default function Home() {
  return (
    <div className="lp-wrap">
      {/* Promo bar — Wispr-style announcement strip */}
      <div className="lp-promo" role="note">
        <Link href="/sign-up">
          <span className="lp-promo-dot" aria-hidden="true" />
          <strong>Recursion course is live.</strong> Take the short
          diagnostic and see your knowledge map — free.
        </Link>
      </div>

      {/* Nav */}
      <div className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <Link href="/" className="lp-brand" aria-label="Tutorio home">
            <span className="lp-brand-mark" aria-hidden="true">
              T
            </span>
            Tutorio
          </Link>
          <nav className="lp-nav-links" aria-label="Primary">
            <Link href="#how">How it works</Link>
            <Link href="#session">Live session</Link>
            <Link href="#mastery">Mastery</Link>
            <Link href="#faq">FAQ</Link>
          </nav>
          <div className="lp-nav-cta">
            <Link href="/sign-in" className="lp-signin">
              Sign in
            </Link>
            <Link href="/sign-up" className="lp-btn lp-btn-dark lp-btn-sm">
              Start learning free
            </Link>
          </div>
        </div>
      </div>

      {/* Hero — "Don't type, just speak" → "Don't just read. Actually learn." */}
      <section className="lp-hero" aria-labelledby="lp-h1">
        <span className="lp-eyebrow">
          <i aria-hidden="true" /> TUTORIO · ADAPTIVE LEARNING SYSTEM
        </span>
        <h1 className="lp-h1" id="lp-h1">
          Don&apos;t just read. <em>Actually learn.</em>
        </h1>
        <p className="lp-sub">
          Tutorio diagnoses what you already know, teaches only the missing
          piece, and proves mastery with evidence — not vibes. Starting with{" "}
          <strong>recursion</strong>, expanding to any programming or maths
          topic you name.
        </p>
        <div className="lp-hero-cta">
          <Link href="/sign-up" className="lp-btn lp-btn-dark">
            Start learning free <span className="lp-arrow" aria-hidden="true">→</span>
          </Link>
          <Link href="#how" className="lp-btn lp-btn-ghost">
            See how it works
          </Link>
        </div>
        <p className="lp-micro">
          Free to start · No credit card · short diagnostic
        </p>

        {/* Before / after — homage to Wispr's messy-speech → polished-text demo */}
        <div className="lp-demo" role="img" aria-label="Comparison of passive studying versus learning with Tutorio's adaptive loop">
          <article className="lp-demo-card">
            <header>
              <span className="lp-dot" style={{ background: "#e5484d" }} />
              <span className="lp-dot" style={{ background: "#f5a524" }} />
              <span className="lp-dot" style={{ background: "#d9d4c4" }} />
              &nbsp;PASSIVE STUDYING
            </header>
            <div className="lp-demo-body lp-demo-messy">
              <span className="lp-tag lp-tag-messy">Before Tutorio</span>
              <p>
                <s>Watched a 2-hour recursion video</s> twice…
              </p>
              <p>
                I think the base case <s>goes at the end? or the start?</s> and
                honestly <s>the whole thing&apos;s been kind of chaotic</s>, nobody
                really knows what&apos;s going on.
              </p>
              <p>
                Told myself I&apos;d <s>practice by Friday, although it&apos;ll
                probably slip</s>. Still can&apos;t write factorial from scratch.
              </p>
            </div>
          </article>
          <article className="lp-demo-card lp-demo-clean">
            <header>
              <span className="lp-dot" style={{ background: "#14532d" }} />
              <span className="lp-dot" style={{ background: "#2047ff" }} />
              <span className="lp-dot" style={{ background: "#c8f169" }} />
              &nbsp;WITH TUTORIO
            </header>
            <div className="lp-demo-body">
              <span className="lp-tag lp-tag-clean">After 1 session</span>
              <div className="lp-clean-line">
                <span className="lp-check" aria-hidden="true">✓</span>
                <div>
                  Diagnostic placed you: functions ✓, parameters ✓
                  <small>Working on → base cases</small>
                </div>
              </div>
              <div className="lp-clean-line">
                <span className="lp-check doing" aria-hidden="true">→</span>
                <div>
                  Targeted reteach: one small idea, one retry
                  <small>Isolate the stopping condition, then try again</small>
                </div>
              </div>
              <div className="lp-clean-line">
                <span className="lp-check" aria-hidden="true">✓</span>
                <div>
                  Novel transfer question answered independently
                  <small>Evidence recorded, not just &ldquo;feels learned&rdquo;</small>
                </div>
              </div>
              <span className="lp-mastery-pill">
                Mastery: <b>DEVELOPING → PROFICIENT</b>
              </span>
            </div>
          </article>
        </div>
        <p className="lp-demo-caption">
          Messy understanding in, demonstrated mastery out — the rules pick the
          next step, not the LLM.
        </p>
      </section>

      {/* Social proof marquee */}
      <div className="lp-proof" aria-label="Topics Tutorio teaches">
        <p className="lp-proof-label">STARTING WITH RECURSION · EXPANDING TO</p>
        <div className="lp-marquee" aria-hidden="true">
          <span>
            Base cases &nbsp;·&nbsp; <em>Call stacks</em> &nbsp;·&nbsp; Divide &amp;
            conquer &nbsp;·&nbsp; <em>Memoization</em> &nbsp;·&nbsp; Tree traversal
            &nbsp;·&nbsp; <em>Induction proofs</em> &nbsp;·&nbsp; Dynamic programming
            &nbsp;·&nbsp;{" "}
          </span>
          <span>
            Base cases &nbsp;·&nbsp; <em>Call stacks</em> &nbsp;·&nbsp; Divide &amp;
            conquer &nbsp;·&nbsp; <em>Memoization</em> &nbsp;·&nbsp; Tree traversal
            &nbsp;·&nbsp; <em>Induction proofs</em> &nbsp;·&nbsp; Dynamic programming
            &nbsp;·&nbsp;{" "}
          </span>
        </div>
      </div>

      {/* Stat split */}
      <section className="lp-section" aria-label="Why adaptive beats passive">
        <div className="lp-split">
          <div className="lp-stat lp-stat-old">
            <div className="lp-stat-num">45 min</div>
            <p>
              of re-watching the same explanation, then freezing on a blank
              editor when the base case won&apos;t come.
            </p>
          </div>
          <div className="lp-stat lp-stat-new">
            <div className="lp-stat-num">1 loop</div>
            <p>
              Diagnose → teach the gap → attempt → targeted reteach → prove it
              on a novel question. Evidence you can point to.
            </p>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="lp-section" id="how" aria-labelledby="lp-how">
        <p className="lp-kicker">HOW IT WORKS</p>
        <h2 className="lp-h2" id="lp-how">
          Learn at the speed <em>you can prove.</em>
        </h2>
        <p className="lp-lede">
          Three moves, repeated until mastery. The system models what you know,
          picks the next learning action with rules (never vibes), and keeps
          every step small enough to finish.
        </p>
        <div className="lp-steps">
          <article className="lp-step">
            <span className="lp-step-no">Step 01</span>
            <h3>Diagnose first</h3>
            <p>
              A short diagnostic maps your knowledge: what&apos;s solid, what&apos;s
              shaky, what&apos;s missing. No hour-long placement test.
            </p>
            <div className="lp-mini">
              You understand: ✓ Functions · ✓ Parameters
              <br />
              We&apos;re working on: <strong>→ Base cases</strong>
            </div>
          </article>
          <article className="lp-step">
            <span className="lp-step-no">Step 02</span>
            <h3>Teach the gap</h3>
            <p>
              One focused lesson on the single missing idea. Then you attempt —
              never a full solution handed over first.
            </p>
            <div className="lp-mini">
              What will this return?
              <code>fact(0) → ?{"\n"}fact(n) = n * fact(n-1)</code>
            </div>
          </article>
          <article className="lp-step">
            <span className="lp-step-no">Step 03</span>
            <h3>Prove mastery</h3>
            <p>
              Errors get diagnosed by type, retaught in isolation, then retried —
              plus a novel transfer question as the receipt.
            </p>
            <div className="lp-mini">
              Confidence:
              <span className="lp-confidence" aria-label="Confidence selector preview">
                <span>Low</span>
                <span className="on">Medium</span>
                <span>High</span>
              </span>
            </div>
          </article>
        </div>
      </section>

      {/* Live session preview */}
      <section className="lp-section" id="session" aria-labelledby="lp-session-h">
        <p className="lp-kicker">A REAL SESSION</p>
        <h2 className="lp-h2" id="lp-session-h">
          Built around <em>how you get unstuck,</em> not how we lecture.
        </h2>
        <div className="lp-session">
          <article className="lp-panel" aria-label="Example learning session">
            <header>
              <span>RECURSION · SESSION 3</span>
              <span>●○○○○○○ 2/8</span>
            </header>
            <div className="lp-panel-body">
              <ul className="lp-know">
                <li className="done">✓ Functions</li>
                <li className="done">✓ Parameters</li>
                <li className="now">→ Base cases</li>
              </ul>
              <p className="lp-question">
                What will this function return for an input of 3 — and what
                stops it from running forever?
              </p>
              <p className="lp-answer" aria-hidden="true">
                [ your answer goes here — attempt first ]&nbsp;&nbsp;Need help? [ Hint ]
              </p>
            </div>
          </article>
          <article className="lp-panel lp-feedback" aria-label="Example feedback">
            <header>
              <span>FEEDBACK</span>
              <span>ERROR TYPE: MISSING BASE CASE</span>
            </header>
            <div className="lp-panel-body">
              <h3>
                Not quite — <em>but close.</em>
              </h3>
              <p>
                Your recursive call is correct, but the function has no
                condition that stops the recursion. Let&apos;s isolate that one
                idea with a smaller example, then you retry.
              </p>
              <Link href="/sign-up" className="lp-btn lp-btn-ghost">
                Try a smaller example <span className="lp-arrow" aria-hidden="true">→</span>
              </Link>
            </div>
          </article>
        </div>
      </section>

      {/* Features */}
      <section className="lp-section" aria-labelledby="lp-feat">
        <div className="lp-center">
          <p className="lp-kicker">WHY IT WORKS</p>
          <h2 className="lp-h2" id="lp-feat">
            Your knowledge <em>stays yours</em> — proven, not promised.
          </h2>
        </div>
        <div className="lp-grid">
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">✎</div>
            <h3>Attempt-first, always</h3>
            <p>You try before you&apos;re told. Retrieval builds memory; rereading doesn&apos;t.</p>
          </article>
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">◧</div>
            <h3>Small chunks</h3>
            <p>One concept, one question, one correction. Explanations stay focused and finishable.</p>
          </article>
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">◎</div>
            <h3>Rules pick, LLM teaches</h3>
            <p>Mastery logic and next-step selection are deterministic rules — the model never freelances your curriculum.</p>
          </article>
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">✓</div>
            <h3>Evidence-based mastery</h3>
            <p>DEVELOPING → PROFICIENT → MASTERED, each earned with independent correct answers and a spaced retest.</p>
          </article>
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">✦</div>
            <h3>Any topic you name</h3>
            <p>Name a basic programming or maths topic — Tutorio builds a verified course with layered answer checks.</p>
          </article>
          <article className="lp-feature">
            <div className="lp-feature-ico" aria-hidden="true">♡</div>
            <h3>No fake gamification</h3>
            <p>No arbitrary points or streaks. Progress bars reflect real demonstrated knowledge.</p>
          </article>
        </div>
      </section>

      {/* Mastery timeline */}
      <section className="lp-section" id="mastery" aria-labelledby="lp-mastery-h">
        <div className="lp-mastery">
          <p className="lp-kicker" style={{ color: "var(--lp-mint)" }}>MASTERY, EARNED</p>
          <h2 className="lp-h2" id="lp-mastery-h">
            From “I watched it” to <em>“I can do it cold.”</em>
          </h2>
          <p className="lp-lede">
            Mastery isn&apos;t a badge — it&apos;s a state backed by evidence.
            MASTERED requires an independent correct answer at least 7 days
            later. That&apos;s the receipt.
          </p>
          <div className="lp-track">
            <div className="lp-stage">
              <div className="lp-stage-dot" aria-hidden="true" />
              <h3>DEVELOPING</h3>
              <p>Core attempts with hints. Errors diagnosed by misconception type.</p>
            </div>
            <div className="lp-stage">
              <div className="lp-stage-dot" aria-hidden="true" />
              <h3>PROFICIENT</h3>
              <p>Novel transfer question answered independently. Retry loop closed.</p>
            </div>
            <div className="lp-stage">
              <div className="lp-stage-dot" aria-hidden="true" />
              <h3>MASTERED</h3>
              <p>Spaced retest passed 7+ days later. Progress persists across sessions.</p>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="lp-section" id="faq" aria-labelledby="lp-faq-h">
        <div className="lp-center">
          <h2 className="lp-h2" id="lp-faq-h">
            Questions, <em>answered.</em>
          </h2>
        </div>
        <div className="lp-faq">
          <details>
            <summary>Is Tutorio just another AI chatbot tutor?</summary>
            <p>No. The interface feels like a focused learning environment, not a chatroom — and internally the LLM never decides what you learn next. Deterministic rules own mastery and step selection; models only generate and check content inside those guardrails.</p>
          </details>
          <details>
            <summary>What do I actually do in a session?</summary>
            <p>Attempt questions, mark your confidence (low / medium / high), ask for a hint when stuck, and retry after targeted reteach. Every session ends with visible progress: what you knew, what you fixed, what&apos;s next.</p>
          </details>
          <details>
            <summary>How is mastery decided?</summary>
            <p>In steps: DEVELOPING, then PROFICIENT after a novel transfer question, then MASTERED only after an independent correct answer at least 7 days later. Each transition needs evidence — not time spent or videos watched.</p>
          </details>
          <details>
            <summary>Which topics are available?</summary>
            <p>The MVP ships with a hand-authored recursion course and can build a verified course for any basic programming or maths topic you name — with structural checks, sandboxed answer recomputation, and an independent model solve before anything reaches you.</p>
          </details>
          <details>
            <summary>Is it free?</summary>
            <p>Yes — the recursion course and diagnostic are free while we&apos;re in MVP. Create an account to save your progress; your mastery state persists across sessions.</p>
          </details>
        </div>
      </section>

      {/* Final CTA */}
      <section className="lp-final" aria-labelledby="lp-final-h">
        <h2 id="lp-final-h">
          Understanding is easy to fake. <em>Proof isn't.</em>
        </h2>
        <p>
          Take the short recursion diagnostic. See exactly what you know,
          fix the one hole that matters, and walk out with evidence.
        </p>
        <div style={{ display: "flex", gap: "0.8rem", justifyContent: "center", flexWrap: "wrap" }}>
          <Link href="/sign-up" className="lp-btn lp-btn-accent">
            Create a free account <span className="lp-arrow" aria-hidden="true">→</span>
          </Link>
          <Link href="/sign-in" className="lp-btn lp-btn-ghost" style={{ borderColor: "rgb(255 255 255 / 0.3)", color: "#fff" }}>
            Sign in
          </Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="lp-footer">
        <span>© 2026 Tutorio · Don&apos;t just get an explanation.</span>
        <nav aria-label="Footer">
          <Link href="/sign-up">Get started</Link>
          <Link href="/sign-in">Sign in</Link>
          <Link href="#how">How it works</Link>
          <Link href="#faq">FAQ</Link>
        </nav>
      </footer>
    </div>
  );
}
