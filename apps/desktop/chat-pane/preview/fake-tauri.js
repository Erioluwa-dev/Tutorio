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
window.__TAURI__ = {
  core: {
    invoke: async (command, args) => {
      if (command === "list_courses") return courses;
      if (command === "chat_view") return { messages: args.courseId === null ? messages : [], notice: null };
      if (command === "chat_send") {
        messages = [...messages, { id: messages.length + 1, role: "learner", text: args.text, created: t }];
        await new Promise((done) => setTimeout(done, 1500));
        if (mode === "notice") return { messages, notice: fix };
        messages = [...messages, { id: messages.length + 1, role: "agent", text: "Good question. Let's work through it together.", created: t }];
        return { messages, notice: null };
      }
      throw new Error(`fake-tauri: no answer for ${command}`);
    },
  },
};
