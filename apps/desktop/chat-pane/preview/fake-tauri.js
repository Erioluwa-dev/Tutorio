// Stand-in for the Tauri globals so the built pane can be opened as a plain file for a screenshot pass. Not shipped.
// ?state=empty shows the greeting; ?state=notice makes a send return the no-CLI fix; default is a short conversation.
const mode = new URLSearchParams(location.search).get("state");
const t = "2026-12-09T10:00:00Z";
const courses = [{ id: "c1", title: "STA111 Descriptive Statistics" }, { id: "c2", title: "MTH101 Calculus" }];
let messages = mode === "empty" ? [] : [
  { id: 1, role: "learner", text: "What's the difference between the mean and the median?", created: t },
  { id: 2, role: "agent", text: "The mean adds every value and divides by how many there are. The median is the middle value once the data is sorted.\n\nA few very large values pull the mean up but barely move the median, so the median is the better summary for skewed data like incomes.", created: t },
  { id: 3, role: "learner", text: "So for 2, 3, 3, 4, 40 the median is 3?", created: t },
  { id: 4, role: "agent", text: "Yes. Sorted, the middle (third) value is 3. The mean is 10.4, pulled up by the 40.", created: t },
];
const fix = "Claude Code isn't installed on this computer, so your study agent can't reply. Install it and sign in, or choose another lead tutor in Council.";
// Setup scene: pick STA111 in the picker. Its thread holds a proposed setup card (K-004); confirm or dismiss settles it.
let study = { title: courses[0].title, examDate: "2027-01-14", targetPercent: 70, targetGrade: "A", preparedness: 2, hoursPerWeek: 6 };
let card = { id: 7, kind: "setup", state: "proposed", created: t, payload: { examDate: "2027-01-14", targetPercent: 70, preparedness: 2, hoursPerWeek: 6 } };
// ?state=diagnostic: the setup is settled and the agent has proposed a 3-question diagnostic (K-005). Each answer is
// marked here as the backend marks it (a choice answer is the option's text), then an agent comment lands through
// tutorio:chat-message, as it does after a real answer.
const diagnosticMode = mode === "diagnostic";
if (diagnosticMode) card = { ...card, state: "confirmed" };
// ?state=plan: the diagnostic is finished and the agent showed a plan card (K-006); open it from the thread to see the
// readiness and week plan from plan_view. ?state=plan-unmeasured: nothing measured yet and no hours set.
const planMode = mode === "plan" || mode === "plan-unmeasured";
if (planMode) card = { ...card, state: "confirmed" };
const planCard = { id: 41, kind: "plan", state: "shown", created: t };
const planView = mode === "plan-unmeasured" ? {
  courseId: "c1", measuredPercent: null, measuredLabel: "Not measured yet", selfRated: { value: 2, label: "Shaky" },
  targetPercent: 70, targetGrade: "A", grade: null, gapPoints: null,
  verdict: "Take the diagnostic to see where you stand.", selfRatingNote: null,
  topics: [
    { name: "Central tendency", mastery: "unknown", weightPercent: 22 },
    { name: "Dispersion", mastery: "unknown", weightPercent: 18 },
  ],
  hoursPerWeek: null, daysLeft: 36, plan: [], totalMinutes: 0,
} : {
  courseId: "c1", measuredPercent: 48, measuredLabel: "48%", selfRated: { value: 2, label: "Shaky" },
  targetPercent: 70, targetGrade: "A", grade: "D", gapPoints: 22,
  verdict: "You are 22 points short of an A.", selfRatingNote: "You rated yourself “Shaky”. That was about right.",
  topics: [
    { name: "Central tendency", mastery: "developing", weightPercent: 22 },
    { name: "Dispersion", mastery: "introduced", weightPercent: 18 },
    { name: "Index numbers", mastery: "unknown", weightPercent: 16 },
    { name: "Frequency distributions", mastery: "proficient", weightPercent: 14 },
  ],
  hoursPerWeek: 6, daysLeft: 36,
  plan: [
    { dayLabel: "Today", topic: "Index numbers", task: "Learn the basics from the notes", minutes: 120 },
    { dayLabel: "Thu", topic: "Dispersion", task: "variance and SD", minutes: 120 },
    { dayLabel: "Sat", topic: "Mixed practice", task: "the 2024 past paper", minutes: 120 },
  ],
  totalMinutes: 360,
};
const questions = [
  { concept: "Frequency tables", prompt: "In a frequency table, what does the cumulative frequency of a class show?", options: ["How often that class occurs", "The total of all frequencies up to and including that class", "The class width times its frequency", "The midpoint of the class"], key: 1, explanation: "Cumulative frequency adds each class's frequency to all the classes before it, so the last class shows the total." },
  { concept: "Measures of central tendency", prompt: "The marks of 7 students are 12, 15, 11, 15, 18, 20, 15. What is the median mark?", options: ["11", "15", "15.1", "18"], key: 1, explanation: "15.1 is the mean, not the median. Order the marks first: 11, 12, 15, 15, 15, 18, 20. The middle (4th) value is 15." },
  { concept: "Dispersion", prompt: "Which measure of spread uses every value in the data set?", options: ["Range", "Interquartile range", "Standard deviation", "Mode"], key: 2, explanation: "The standard deviation measures how far every value lies from the mean; the range and IQR use only a few values." },
];
const comments = [
  "Good start: you read cumulative frequency correctly.",
  "Close. You worked out the mean, not the median, the most common slip on this topic. Sort the values first, then take the middle one.",
  "Right again. Two of three: the median is the one to revisit first.",
];
let diagnostic = { id: 21, kind: "diagnostic", state: "proposed", created: t, payload: { concepts: questions.map((q) => q.concept), status: null, total: 0, answered: 0, results: [], assisted: false } };
let diagnosticComments = [];
const questionView = (index) => {
  const q = questions[index];
  return q ? { index, total: questions.length, concept: q.concept, prompt: q.prompt, options: q.options, kind: "choice" } : null;
};
// K-007 session scenes. ?state=session: the agent proposed a practice set. ?state=mock-proposed: a mock waits instead.
// ?state=course-mock: the same proposal as the backend sends a course mock, with a null topic; Start and answer it.
// While a mock runs, every chat_send is refused; a reply in c1 while another set is open marks that set as assisted.
// ?state=mock: a confirmed mock, 2 of 5 answered, deadline ~4 min ahead (?left=SECONDS overrides, 0 = time is up).
// ?state=mock-done: the mock's last question; save it and "See results" shows the marked results.
// The plan scene's "Start today's session" returns a confirmed today card answered through the same commands.
const sessionModes = ["session", "mock-proposed", "course-mock", "mock", "mock-done"];
const sessionMode = sessionModes.includes(mode);
if (sessionMode) card = { ...card, state: "confirmed" };
const params = new URLSearchParams(location.search);
const leftSeconds = Number(params.get("left") ?? 240);
const sessionQuestions = {
  practice: [
    { concept: "Index numbers", prompt: "A basket cost ₦2,000 in the base year and ₦2,500 now. What is the price index?", options: ["25", "80", "125", "250"], key: 2, explanation: "Index = current ÷ base × 100 = 2,500 ÷ 2,000 × 100 = 125." },
    { concept: "Index numbers", prompt: "What does an index of 92 tell you about prices since the base year?", options: ["They rose 92%", "They fell 8%", "They rose 8%", "They fell 92%"], key: 1, explanation: "The base year is 100, so 92 is 8 points, or 8%, below it." },
    { concept: "Index numbers", prompt: "Which index weights prices by base-year quantities?", options: ["Paasche", "Laspeyres", "Fisher", "Simple aggregate"], key: 1, explanation: "Laspeyres keeps the base-year basket; Paasche uses the current year's." },
  ],
  mock: [
    ...questions,
    { concept: "Index numbers", prompt: "A basket cost ₦2,000 in the base year and ₦2,500 now. What is the price index?", options: ["25", "80", "125", "250"], key: 2, explanation: "" },
    { concept: "Dispersion", prompt: "The variance of a data set is 16. What is its standard deviation?", options: ["4", "8", "16", "256"], key: 0, explanation: "" },
  ],
};
const sessionCards = new Map();
const addSession = (s) => { sessionCards.set(s.id, s); return s; };
const mockAnswered = mode === "mock-done" ? 4 : 2;
const mockPayload = (answered) => ({
  sessionKind: "mock", topic: null, title: "STA111 mock exam", minutes: 30, activityId: null,
  status: "active", total: 5, answered, results: [], deadline: Date.now() + leftSeconds * 1000, assisted: false,
});
if (mode === "session") addSession({ id: 51, kind: "session", state: "proposed", created: t, set: "practice", picks: [], payload: { sessionKind: "practice", topic: "Index numbers", title: "Index numbers practice", minutes: 25, activityId: "a-index-1", status: null, total: 0, answered: 0, results: [], deadline: null, assisted: false } });
if (mode === "mock-proposed" || mode === "course-mock") addSession({ id: 52, kind: "session", state: "proposed", created: t, set: "mock", picks: [], payload: { ...mockPayload(0), status: null, total: 0, deadline: null } });
if (mode === "mock" || mode === "mock-done") addSession({ id: 52, kind: "session", state: "confirmed", created: t, set: "mock", picks: sessionQuestions.mock.slice(0, mockAnswered).map((q, i) => q.options[i === 1 ? 2 : q.key]), payload: mockPayload(mockAnswered) });
const cardOf = (s) => ({ id: s.id, kind: s.kind, state: s.state, created: s.created, payload: s.payload });
const sessionQuestionView = (s) => {
  const q = sessionQuestions[s.set][s.payload.answered];
  return q ? { index: s.payload.answered, total: s.payload.total, concept: q.concept, prompt: q.prompt, options: q.options, kind: "choice", deadline: s.payload.deadline } : null;
};
const sessionMessages = () => [...sessionCards.values()].map((s) => ({
  id: 60 + s.id, role: "agent", created: t, card: cardOf(s),
  text: s.set === "mock" ? "A timed mock under exam conditions: five questions, marks at the end." : "Index numbers are next on your plan. Here is a short practice set.",
}));
// ?state=journey chains the scenes on one page load for preview/journey.mjs: STA111 starts empty; a send there gets a
// setup proposal; confirming it brings the diagnostic; the last diagnostic comment brings the plan card, and from then
// plan_view and start_today answer as in the plan scene.
const journeyMode = mode === "journey";
let journeySent = [];
let journeyReplied = false;
// STA111 sends after the scene's opening, kept at the end of its thread.
let courseSent = [];
const mockRunning = () => [...sessionCards.values()].some((s) => s.set === "mock" && s.state === "confirmed" && s.payload.status === "active"
  && (s.payload.deadline === null || Date.now() < s.payload.deadline));
// As in chat.rs: reading the question or answering after the deadline marks the mock with the answers saved so far.
const closeTimedOut = (s) => {
  const p = s.payload;
  if (p.status !== "active" || p.deadline === null || Date.now() < p.deadline) return false;
  s.payload = { ...p, status: "complete", results: s.picks.map((a, i) => mark(s, i, a)) };
  return true;
};
const markAssisted = () => {
  for (const s of sessionCards.values()) {
    if (s.set !== "mock" && s.state === "confirmed" && s.payload.status === "active") s.payload = { ...s.payload, assisted: true };
  }
  if (diagnostic.state === "confirmed" && diagnostic.payload.status === "active") diagnostic = { ...diagnostic, payload: { ...diagnostic.payload, assisted: true } };
};
const diagnosticDone = () => diagnostic.payload.status === "complete";
const hasPlan = () => planMode || (journeyMode && diagnosticDone());
const journeyThread = () => [
  ...journeySent,
  ...(journeyReplied ? [{ id: 12, role: "agent", text: "I filled in your exam details from your course. Check them, change anything that's off, then confirm.", created: t, card, steps: journeySteps }] : []),
  ...(card.state === "confirmed" ? [{ id: 14, role: "agent", text: "Your setup is saved. A short diagnostic will show where you stand: three questions, marked by code; I'll comment after each one.", created: t, card: diagnostic, steps: [
    { title: "Saved your setup", detail: `Exam on 14 January, aiming for ${String(study.targetPercent)}%`, state: "done" },
    { title: "Proposed a diagnostic", detail: "3 questions", state: "done" },
  ] }] : []),
  ...diagnosticComments,
  ...(diagnosticDone() && diagnosticComments.length === questions.length ? [{ id: 40, role: "agent", text: `${String(Math.max(study.targetPercent - 48, 0))} points to find in 36 days. Start with index numbers: 16% of the marks and not tested yet.`, created: t, card: planCard, steps: [
    { title: "Scored your diagnostic", detail: "Every answer graded automatically", state: "done" },
    { title: "Drafted your week", detail: `3 sessions · ${String(study.hoursPerWeek)} h, your weekly budget`, state: "done" },
  ] }] : []),
  ...sessionMessages(),
];
const journeySteps = [
  { title: "Read your course", detail: "STA111", state: "done" },
  { title: "Checked your exam date", detail: "14 January, from your course", state: "done" },
  { title: "Proposed a setup", detail: "Sent to you to confirm", state: "done" },
];
const courseThread = () => [...sceneThread(), ...courseSent];
const sceneThread = () => journeyMode ? journeyThread() : sessionMode ? [
  { id: 11, role: "learner", text: "Help me prep for STA111", created: t, card: null },
  { id: 12, role: "agent", text: "Your setup is saved: exam on 14 January, aiming for 70%.", created: t, card },
  ...sessionMessages(),
] : planMode ? [
  { id: 11, role: "learner", text: "Help me prep for STA111", created: t, card: null },
  { id: 12, role: "agent", text: "Your setup is saved: exam on 14 January, aiming for 70%.", created: t, card },
  { id: 15, role: "agent", text: "22 points to find in 36 days. Start with index numbers: 16% of the marks and not tested yet.", created: t, card: planCard, steps: [
    { title: "Scored your diagnostic", detail: "Every answer graded automatically", state: "done" },
    { title: "Drafted your week", detail: "3 sessions · 6 h, your weekly budget", state: "done" },
  ] },
  ...sessionMessages(),
] : diagnosticMode ? [
  { id: 11, role: "learner", text: "Help me prep for STA111", created: t, card: null },
  { id: 12, role: "agent", text: "Your setup is saved: exam on 14 January, aiming for 70%.", created: t, card },
  { id: 13, role: "learner", text: "Where do I stand right now?", created: t, card: null },
  { id: 14, role: "agent", text: "A short diagnostic will tell us. Three questions, marked by code; I'll comment after each one.", created: t, card: diagnostic, steps: [
    { title: "Read your course", detail: "STA111", state: "done" },
    { title: "Proposed a diagnostic", detail: "3 questions", state: "done" },
  ] },
  ...diagnosticComments,
] : [
  { id: 11, role: "learner", text: "Help me prep for STA111", created: t, card: null },
  { id: 12, role: "agent", text: "I filled in your exam details from your course. Check them, change anything that's off, then confirm.", created: t, card, steps: [
    { title: "Read your course", detail: "STA111", state: "done" },
    { title: "Proposed a setup", detail: "Sent to you to confirm", state: "done" },
  ] },
];
// A send's steps, frame by frame: each frame is what the app emits as the run moves on. ?pace=ms slows it for a capture.
const runPace = Number(new URLSearchParams(location.search).get("pace") ?? 500);
const course = { title: "Read your course", detail: "STA111" };
const readiness = { title: "Checked your readiness", detail: "How much of the course you have covered" };
const goal = { title: "Checked your goal", detail: "Exam date, target and study hours" };
const stepFrames = [
  [{ ...course, state: "running" }],
  [{ ...course, state: "done" }, { ...readiness, state: "running" }],
  [{ ...course, state: "done" }, { ...readiness, state: "failed" }, { ...goal, state: "running" }],
  [{ ...course, state: "done" }, { ...readiness, state: "failed" }, { ...goal, state: "done" }],
];
function mark(s, index, answer) {
  const q = sessionQuestions[s.set][index];
  const expected = q.options[q.key];
  const correct = answer.trim().toLowerCase() === expected.trim().toLowerCase();
  return { concept: q.concept, prompt: q.prompt, answer, correct, expected, verdict: correct ? "correct" : "incorrect" };
}
const listeners = new Set();
const emit = (event, payload) => { for (const l of listeners) if (l.event === event) l.handler({ event, payload }); };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const grade = (p) => (p >= 70 ? "A" : p >= 60 ? "B" : p >= 50 ? "C" : p >= 45 ? "D" : p >= 40 ? "E" : "F");
window.__TAURI__ = {
  core: {
    invoke: async (command, args) => {
      if (command === "list_courses") return courses;
      if (command === "study_view") return args.courseId === "c1" ? study : null;
      if (command === "plan_view") {
        if (!hasPlan() || args.courseId !== "c1") throw new Error("No plan for this course yet.");
        if (!journeyMode) return planView;
        // The journey's target is whatever the learner confirmed, so the gap follows it.
        const gap = Math.max(study.targetPercent - 48, 0);
        return { ...planView, targetPercent: study.targetPercent, targetGrade: study.targetGrade, gapPoints: gap, verdict: `You are ${String(gap)} points short of an ${study.targetGrade}.`, hoursPerWeek: study.hoursPerWeek };
      }
      if (command === "chat_view") return { messages: args.courseId === null ? messages : args.courseId === "c1" ? courseThread() : [], notice: null };
      if (command === "start_today") {
        if (!hasPlan() || args.courseId !== "c1") throw new Error("Set your weekly study hours first.");
        await wait(300);
        const underWay = [...sessionCards.values()].find((s) => s.payload.sessionKind === "today" && s.state === "confirmed" && s.payload.status === "active");
        const today = underWay ?? addSession({ id: Math.max(52, ...sessionCards.keys()) + 1, kind: "session", state: "confirmed", created: t, set: "practice", picks: [], payload: { sessionKind: "today", topic: "Index numbers", title: "Index numbers practice", minutes: 120, activityId: "a-index-1", status: "active", total: 3, answered: 0, results: [], deadline: null, assisted: false } });
        return cardOf(today);
      }
      const s = sessionCards.get(args?.cardId);
      if (s && command === "chat_card_confirm") {
        if (s.state !== "proposed") throw new Error("That session was already settled.");
        await wait(300);
        s.state = "confirmed";
        s.payload = { ...s.payload, status: "active", total: sessionQuestions[s.set].length, deadline: s.set === "mock" ? Date.now() + 30 * 60000 : null };
        return { messages: courseThread(), notice: null };
      }
      if (s && command === "chat_card_dismiss") {
        if (s.state !== "proposed") throw new Error("That session was already settled.");
        s.state = "dismissed";
        return { messages: courseThread(), notice: null };
      }
      if (s && command === "diagnostic_current") {
        if (s.state !== "confirmed") throw new Error("Start this session first.");
        closeTimedOut(s);
        return s.payload.status === "complete" ? null : sessionQuestionView(s);
      }
      if (s && command === "diagnostic_answer") {
        const p = s.payload;
        if (p.status !== "active") throw new Error("This session is already finished.");
        if (closeTimedOut(s)) throw new Error("Time is up for this mock. It was marked with the answers you gave.");
        if (args.index !== p.answered) throw new Error("Answer the current question first.");
        await wait(300);
        s.picks = [...s.picks, args.answer];
        const answered = p.answered + 1;
        const done = answered >= p.total;
        const mock = s.set === "mock";
        const result = mark(s, args.index, args.answer);
        // A mock holds back its marks: results appear only once it is complete.
        const results = mock ? (done ? s.picks.map((a, i) => mark(s, i, a)) : []) : [...p.results, result];
        s.payload = { ...p, answered, results, status: done ? "complete" : "active" };
        const q = sessionQuestions[s.set][args.index];
        return mock
          ? { correct: null, expected: null, explanation: "", next: sessionQuestionView(s) }
          : { correct: result.correct, expected: result.expected, explanation: q.explanation, next: sessionQuestionView(s) };
      }
      if (command === "chat_card_confirm" && args.cardId === diagnostic.id) {
        if (diagnostic.state !== "proposed") throw new Error("That diagnostic was already settled.");
        await wait(300);
        diagnostic = { ...diagnostic, state: "confirmed", payload: { ...diagnostic.payload, status: "active", total: questions.length } };
        return { messages: courseThread(), notice: null };
      }
      if (command === "chat_card_dismiss" && args.cardId === diagnostic.id) {
        if (diagnostic.state !== "proposed") throw new Error("That diagnostic was already settled.");
        diagnostic = { ...diagnostic, state: "dismissed" };
        return { messages: courseThread(), notice: null };
      }
      if (command === "diagnostic_current") {
        if (args.cardId !== diagnostic.id || diagnostic.state !== "confirmed") throw new Error("Start this diagnostic first.");
        return diagnostic.payload.status === "complete" ? null : questionView(diagnostic.payload.answered);
      }
      if (command === "diagnostic_answer") {
        const p = diagnostic.payload;
        if (args.cardId !== diagnostic.id || p.status !== "active") throw new Error("This diagnostic is already finished.");
        if (args.index !== p.answered) throw new Error(args.index < p.answered ? "That question is already answered." : "Answer the current question first.");
        const q = questions[args.index];
        const expected = q.options[q.key];
        const correct = args.answer.trim().toLowerCase() === expected.trim().toLowerCase();
        await wait(300);
        const answered = p.answered + 1;
        const results = [...p.results, { concept: q.concept, prompt: q.prompt, answer: args.answer, correct, expected, verdict: correct ? "correct" : "incorrect" }];
        diagnostic = { ...diagnostic, payload: { ...p, answered, results, status: answered >= questions.length ? "complete" : "active" } };
        // The comment run happens after the reply, as the app's does; it arrives as an event, not in this answer.
        setTimeout(() => {
          diagnosticComments = [...diagnosticComments, { id: 30 + args.index, role: "agent", text: comments[args.index], created: t, card: null }];
          emit("tutorio:chat-message", { courseId: "c1" });
        }, 600);
        return { correct, expected, explanation: q.explanation, next: questionView(answered) };
      }
      if (command === "chat_card_confirm") {
        if (args.cardId !== card.id || card.state !== "proposed") throw new Error("That setup was already settled.");
        await new Promise((done) => setTimeout(done, 400));
        card = { ...card, state: "confirmed", payload: args.payload };
        study = { ...study, ...args.payload, targetGrade: grade(args.payload.targetPercent) };
        return { messages: courseThread(), notice: null, study };
      }
      if (command === "chat_card_dismiss") {
        if (args.cardId !== card.id || card.state !== "proposed") throw new Error("That setup was already settled.");
        card = { ...card, state: "dismissed" };
        return { messages: courseThread(), notice: null };
      }
      if (command === "load_draft") return { content: "", updatedAt: null };
      if (command === "enable_close_confirmation") return null;
      if (command === "study_today") return [];
      if (command === "log_ui_event") return "run-fake";
      if (command === "chat_send" && mockRunning()) throw `A mock exam is running in ${courses[0].title}. Your study agent is back when it ends.`;
      // A run that never ends, for the composer's Stop and timeout.
      if (command === "chat_send" && String(args.text).includes("[hang]")) return new Promise(() => {});
      if (command === "chat_send" && journeyMode && !journeyReplied && args.courseId === "c1") {
        journeySent = [...journeySent, { id: journeySent.length === 0 ? 11 : 1000 + journeySent.length, role: "learner", text: args.text, created: t, card: null }];
        for (let i = 1; i <= journeySteps.length; i += 1) {
          emit("tutorio:chat-steps", { courseId: "c1", steps: journeySteps.slice(0, i).map((s, j) => ({ ...s, state: j < i - 1 ? "done" : "running" })) });
          await wait(runPace);
        }
        emit("tutorio:chat-steps", { courseId: "c1", steps: journeySteps });
        await wait(300);
        journeyReplied = true;
        return { messages: courseThread(), notice: null };
      }
      if (command === "chat_send" && args.courseId === "c1") {
        await wait(runPace);
        const id = 1000 + courseSent.length;
        courseSent = [...courseSent,
          { id, role: "learner", text: args.text, created: t, card: null },
          { id: id + 1, role: "agent", text: "An index compares a price with the base year, which is set to 100.", created: t, card: null }];
        markAssisted();
        return { messages: courseThread(), notice: null };
      }
      if (command === "chat_send") {
        messages = [...messages, { id: messages.length + 1, role: "learner", text: args.text, created: t }];
        if (mode === "notice") {
          await wait(1500);
          return { messages, notice: fix };
        }
        // K-003: the run's steps arrive as tutorio:chat-steps events, then ride on the stored reply.
        for (let i = 0; i < stepFrames.length; i += 1) {
          emit("tutorio:chat-steps", { courseId: args.courseId, steps: stepFrames[i] });
          await wait(i === stepFrames.length - 1 ? 300 : runPace);
        }
        const steps = stepFrames[stepFrames.length - 1];
        messages = [...messages, { id: messages.length + 1, role: "agent", text: "Your exam is in five weeks and you have covered about a third of the course. Start with the spread of data: variance and standard deviation come up in most past papers.", created: t, steps }];
        return { messages, notice: null };
      }
      throw new Error(`fake-tauri: no answer for ${command}`);
    },
  },
  event: {
    listen: async (event, handler) => {
      const entry = { event, handler };
      listeners.add(entry);
      return () => { listeners.delete(entry); };
    },
  },
};
