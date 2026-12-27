const text = (index, kind = 'reply') => {
  const base = `${kind} ${index}: We compare the sample with the current value, then continue through the ordered structure. `;
  if (index % 97 === 0) return `${base}\n\nFor the recurrence, $T(n)=2T(n/2)+n$, so $T(n)=O(n\\log n)$.\n\n\`\`\`js\nconst visit = (node) => node && [visit(node.left), node.value, visit(node.right)];\n\`\`\``;
  if (index % 211 === 0) return base + 'A longer explanation follows. '.repeat(60);
  return base + 'Each step keeps the result inside the selected course context.';
};

export function makeWorkspace({ courses = 40, chats = 600, messages = 30000, notes = 1500, cards = 6000 } = {}) {
  const courseList = Array.from({ length: courses }, (_, i) => ({ id: `course-${i + 1}`, title: `Course ${String(i + 1).padStart(2, '0')}` }));
  const threads = Array.from({ length: chats }, (_, i) => ({
    id: `chat-${i + 1}`,
    title: `Topic ${String(i + 1).padStart(3, '0')}`,
    course: courseList[i % courseList.length]?.id || '',
    messages: [],
    draft: '',
    mode: 'Chat',
    depthMode: 'auto',
    agent: 'Codex',
    model: 'Auto',
    effort: 'Auto',
  }));
  const targetSizes = chats >= 3 && messages >= 3
    ? (messages >= 1220 ? [20, 200, 1000] : [Math.max(1, Math.floor(messages * 0.03)), Math.max(1, Math.floor(messages * 0.15)), Math.max(1, Math.floor(messages * 0.4))])
    : [];
  let left = messages;
  for (let i = 0; i < threads.length; i++) {
    let count;
    if (i < targetSizes.length && left >= targetSizes.slice(i + 1).reduce((a, n) => a + n, 0) + targetSizes[i]) count = targetSizes[i];
    else {
      const remainingThreads = threads.length - i;
      const reserved = targetSizes.slice(i + 1).reduce((a, n) => a + n, 0);
      count = i < targetSizes.length ? targetSizes[i] : Math.floor((left - reserved) / remainingThreads);
      if (i >= targetSizes.length && left - reserved - count * remainingThreads > 0) count++;
    }
    if (i === threads.length - 1) count = left;
    threads[i].messages = Array.from({ length: count }, (_, j) => ({
      role: j % 2 ? 'assistant' : 'user',
      agent: 'Codex',
      text: text(i * 50000 + j, j % 2 ? 'reply' : 'question'),
    }));
    left -= count;
  }

  const studies = {};
  const notesPerThread = Math.ceil(notes / Math.max(1, chats));
  const cardsPerThread = Math.ceil(cards / Math.max(1, chats));
  let noteIndex = 0;
  let cardIndex = 0;
  for (const t of threads) {
    const noteList = [];
    while (noteIndex < notes && noteList.length < notesPerThread) {
      const n = noteIndex++;
      noteList.push({
        title: `Study note ${n + 1}`,
        body: `# Key idea\n\nA deterministic note for course ${n % courses + 1}.\n\n## Worked example\n\n${text(n, 'note')}`,
        versions: [0, 1].map((v) => ({ title: `Study note ${n + 1}`, body: `Earlier revision ${v + 1}. ${text(n + v, 'version')}`, date: 1700000000000 + n * 1000 + v })),
      });
    }
    const deck = [];
    while (cardIndex < cards && deck.length < cardsPerThread) {
      deck.push([`Prompt ${cardIndex + 1}: define the key idea`, `Answer ${cardIndex + 1}: explain it with one example.`]);
      cardIndex++;
    }
    if (noteList.length || deck.length) studies[t.id] = { active: 0, pos: 0, notes: noteList, cards: deck, learned: [], chats: {} };
  }
  return { courses: courseList, root: { threads, current: threads[0]?.id || null, jobs: [], roles: ['Codex', 'Same as lead'], timings: {} }, studies };
}
