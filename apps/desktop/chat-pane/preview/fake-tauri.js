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
const courseThread = () => [
  { id: 11, role: "learner", text: "Help me prep for STA111", created: t, card: null },
  { id: 12, role: "agent", text: "I filled in your exam details from your course. Check them, change anything that's off, then confirm.", created: t, card, steps: [
    { title: "Read your course", detail: "STA111", state: "done" },
    { title: "Proposed a setup", detail: "Waiting for you to confirm it", state: "done" },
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
const listeners = new Set();
const emit = (event, payload) => { for (const l of listeners) if (l.event === event) l.handler({ event, payload }); };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const grade = (p) => (p >= 70 ? "A" : p >= 60 ? "B" : p >= 50 ? "C" : p >= 45 ? "D" : p >= 40 ? "E" : "F");
window.__TAURI__ = {
  core: {
    invoke: async (command, args) => {
      if (command === "list_courses") return courses;
      if (command === "study_view") return args.courseId === "c1" ? study : null;
      if (command === "chat_view") return { messages: args.courseId === null ? messages : args.courseId === "c1" ? courseThread() : [], notice: null };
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
