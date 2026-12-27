(() => {
  'use strict';
  // This policy changes teaching instructions only. Graded evidence is read-only.
  const levels = [
    null,
    [
      'Intuition',
      'Start from a familiar situation. Explain one idea in plain words and define any essential term.',
    ],
    ['Understanding', 'Explain how the parts connect. Trace a small example and show why the next step follows.'],
    ['Application', 'Apply the idea to an unfamiliar example. Model the first step, then let the learner try.'],
    ['Derivation', 'Derive the result carefully from assumptions. Explain the mechanism behind each transition.'],
    [
      'Advanced',
      'Examine assumptions, limits and a counterexample. Use formal reasoning appropriate to the subject.',
    ],
  ];
  const clamp = (n) => Math.max(1, Math.min(5, n));
  const normalize = (value) =>
    String(value || '')
      .toLowerCase()
      .normalize('NFD').replace(/\p{M}/gu, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  async function evidence(thread) {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke || !thread.course) return [];
    try {
      const data = await invoke('rede_depth_evidence', { courseId: thread.course });
      return Array.isArray(data) ? data : [];
    } catch {
      // An unavailable course must never be treated as evidence of poor performance.
      return [];
    }
  }
  // Conservative word forms and one-character errors for long words only.
  function stem(word) {
    if (word.length > 6 && /(?:ion|ive)$/.test(word)) return word.slice(0, -3);
    if (word.length > 5 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    return word;
  }
  function near(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 7 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length >= b.length) i++;
      if (b.length >= a.length) j++;
    }
    return edits + (i < a.length || j < b.length ? 1 : 0) <= 1;
  }
  function matchConcept(text, records) {
    const words = normalize(text).split(' ').filter(Boolean);
    const hits = records.filter((r) => {
      const title = normalize(r.title).split(' ').filter(Boolean);
      if (!title.length || title.join('').length < 3) return false;
      const initials = title.map((word) => word[0]).join('');
      // "SAQ" means a short-answer question, not "Stacks and queues": only plain phrases have initials.
      const plain = !title.some((word) => /^(a|an|and|for|in|of|or|the|to|with)$/.test(word));
      if (plain && title.length > 1 && initials.length >= 3 && words.some((word) => word === initials || word === initials + 's')) return true;
      // A short one-word title needs its exact form: "I set the value" is not about "Sets".
      const same = (a, b) => (title.length === 1 && a.length < 6 ? a === b : near(stem(a), stem(b)));
      return words.some((_, i) => title.every((word, j) => words[i + j] && same(word, words[i + j])));
    });
    // Prefer a longer title containing a shorter title; unrelated hits remain ambiguous.
    const distinct = hits.filter((a) => !hits.some((b) => a !== b &&
      normalize(a.title) !== normalize(b.title) &&
      (' ' + normalize(b.title) + ' ').includes(' ' + normalize(a.title) + ' ')));
    return distinct.length === 1 ? distinct[0] : distinct.length ? false : null;
  }
  // Explicit controls always take priority over these conservative English cues.
  function interpret(input) {
    if (/\b(back to (the |my )?(original |main )?(lesson|topic)|return to (the )?lesson)\b/.test(input))
      return 'return';
    if (
      /\b(don t|dont|do not|no need to) (go deeper|prove|derive|simplify|make (it|this) (simpler|more complicated)|give (me )?(an? )?example|show (me )?(the |a )?proof)|\b(stay here|stay on this|skip the proof|no proof)\b/.test(
        input,
      )
    )
      return 'stay';
    if (
      /\b(i (m|am|dey) (lost|stuck|confused)|i no understand|break am down|make it plain|i (still )?(don t|dont|do not) (get|understand|follow)|explain (that |this |it )?(more )?simply|in simpler words|more simply|too difficult|lost me|slow down|break (it|this) down|too (hard|fast|complex))\b/.test(
        input,
      ) ||
      /^(please )?simplify\b/.test(input)
    )
      return 'simplify';
    if (
      /\b(show|give|explain|walk|derive|prove|why)\b.*\b(proof|derivation|first principles)\b|^(please |can you |could you )?(derive|prove)\b/.test(
        input,
      )
    )
      return 'proof';
    if (
      /\b(go (a (little|bit) )?deeper|more depth|more detail|dive deeper|dig deeper|go into detail|explain in depth)\b/.test(
        input,
      )
    )
      return 'deeper';
    if (/\b(no need (for|of)|without|don t want|dont want) (an? |any |more )?examples?\b/.test(input)) return 'stay';
    if (/\b(example|illustrate|demonstrate)\b/.test(input)) return 'example';
    return 'send';
  }
  const preferenceKey = (course, id) => JSON.stringify([course, id]);
  function remember(preferences, plan) {
    // A one-off proof or a pinned thread should never change the next lesson.
    if (!plan.id || !plan.course || plan.mode !== 'auto' || plan.detour) return;
    if (!['simplify', 'stay', 'return'].includes(plan.request)) return;
    const { level, declined, status } = plan;
    preferences[preferenceKey(plan.course, plan.id)] = { level, declined, status };
  }
  function plan({ thread, preferences = {}, prompt = '', action = 'send', evidence: records = [] }) {
    const previous = thread.depth?.course === (thread.course || '') ? thread.depth : null;
    const named = action === 'send' ? matchConcept(prompt, records) : null;
    const fallback = previous?.id ? records.find((r) => r.id === previous.id) : matchConcept(thread.title, records);
    const concept = named === false ? null : named || fallback;
    // A turn comparing two different concepts has no single progress state.
    const id = concept?.id || '';
    const prior = previous?.id === id ? previous : null;
    const topic = concept?.title || (named === false ? '' : thread.title || '');
    const pin = Number(thread.depthMode);
    const fixed = Number.isInteger(pin) && pin >= 1 && pin <= 5;
    const status = concept?.mastery;
    const concern = status === 'REGRESSED' || !!concept?.misconceptions?.length;
    const ready = ['MASTERED', 'PROFICIENT'].includes(status);
    const baseline = concern ? 1 : ready ? 3 : 2;
    const input = normalize(prompt);
    // Quoted words can be the subject of a question, not an instruction.
    const cues = normalize(prompt.replace(/[\"“][^\"”]*[\"”]/g, ' '));
    const request = action === 'send' ? interpret(cues) : action;
    const mode = fixed ? String(pin) : 'auto';
    const preference = id && thread.course && preferences[preferenceKey(thread.course, id)];
    const resume =
      !prior && !fixed && !concern && preference && preference.status === status && levels[preference.level];
    const same = prior?.mode === mode ? prior : resume ? { ...preference, base: preference.level } : null;
    const starting = fixed ? pin : baseline;
    const last = same?.level || starting;
    let base = same?.base || starting;
    let level = last,
      detour = !!same?.detour;
    let why = fixed
      ? 'Your chosen depth'
      : concern
        ? 'More support based on course progress'
        : ready
          ? 'Based on your course progress'
          : 'Start with the concept';
    let hint = '';
    let declined = !!same?.declined;
    const supportAfterProof = request === 'simplify' && last >= 4;
    if (request === 'return') {
      level = base;
      detour = false;
      declined = true;
      why = 'Back to your lesson';
      hint = 'Resume the original learning objective where the learner left off. Tie the detour back to it.';
    } else if (['deeper', 'accept', 'proof'].includes(request)) {
      if (!detour) base = last;
      level = request === 'proof' ? Math.max(4, last) : clamp(last + 1);
      detour = detour || level > base;
      why = 'You requested more depth';
      declined = false;
      hint = 'The learner has chosen this extension. Go straight into it. No need to ask permission again.';
    } else if (request === 'simplify') {
      level = clamp(last - 1);
      why = 'You asked for more support';
      hint =
        'Revisit just the difficult step in different words. Keep the original objective in view. Offer one small hint before a solution.';
    } else if (request === 'example') {
      why = 'A worked example at this depth';
      hint = 'Give one fresh worked example with different values and make each step visible.';
    } else if (request === 'stay') {
      declined = true;
      why = 'Staying with the current objective';
    } else if (fixed && !detour) {
      level = pin;
    } else if (!fixed && !detour && same && same.status !== status) {
      level = base = baseline;
    } else if (same) {
      why = resume
        ? 'Your previous choice for this topic'
        : same.detour
          ? 'Following your chosen extension'
          : 'Continuing at your current depth';
    }
    const offer =
      !fixed &&
      !detour &&
      !declined &&
      request === 'send' &&
      !concern &&
      !same?.offer &&
      level < 5 &&
      ((ready && concept.transferCorrect === true) ||
        /\b(i understand|got it|that makes sense|i get it now|i m comfortable)\b/.test(input));
    const [label, approach] = levels[level];
    const support = concern
      ? 'Use a short check for understanding before continuing. Do not assume a particular prerequisite gap or misconception.'
      : ready
        ? 'Invite independent reasoning before adding further hints.'
        : 'Use a short check for understanding when helpful.';
    const instruction = [
      'Teaching depth ' + level + ' of 5 (' + label + '). ' + approach,
      hint,
      support,
      'Follow the current question. Do not start a substantial new topic without a request. The interface offers optional extensions.',
      'An explanation or a self-report never awards mastery. Do not change assessment coverage or claim a score.',
    ]
      .filter(Boolean)
      .join(' ');
    return {
      level,
      label,
      why,
      instruction,
      offer,
      detour,
      base,
      topic,
      id,
      mode,
      status,
      declined,
      course: thread.course || '',
      request,
      supportAfterProof,
    };
  }
  // Illustrative examples for the isolated preview. Desktop responses come from the selected CLI.
  function sample(p, prompt = '') {
    const topic = normalize([p.topic, p.section, prompt].filter(Boolean).join(' '));
    if (p.section && /in.order/i.test(p.section)) {
      return [
        'Imagine reading the keys from smallest to largest. Finish the smaller ones before reading the current one.',
        'At 8, visit its left branch first. Read 1, 3, 6, then 8. The right branch follows with 10 and 14.',
        'Try a root of 5 with left child 2 and right child 9. Give 2 a right child 4. In what order will you visit those four nodes?',
        'Prove it by induction. An empty tree is sorted. If both child traversals are sorted, every key in the left list is smaller than the root and every key in the right list larger. Placing the root between them preserves order.',
        'In-order traversal is sorted only if the ordering invariant holds throughout the tree. A left child of 3 that has 9 in its right subtree violates the upper bound imposed by an ancestor 8. Checking parent and child alone misses this.',
      ][clamp(p.level) - 1];
    }
    const recursion = /\b(recursion|recursive|factorial|base case)\b/.test(topic);
    const trees = /\b(bst|tree|trees|nodes?|balance|balanced|subtree|logarithm|search cost)\b/.test(topic);
    if (!recursion && !trees)
      return 'Try “Explain binary search trees” or “Teach me recursion” for a sample at this depth. The desktop app uses your selected agent for other topics.';
    if (p.supportAfterProof)
      return recursion
        ? 'Keep the proof in view. Start with n = 3. After one call, 3 − 1 = 2. After two, 3 − 2 = 1. That is all n − k means. What is left after three calls?'
        : 'Let’s unpack the first line. A perfect tree has one root, two children and four grandchildren. Those are 2⁰, 2¹ and 2². Each level doubles because every parent has two children. How many nodes are at level 3?';
    if (p.offer)
      return recursion
        ? 'You can keep practising the stopping condition or explore why the recursion must end for every valid input.'
        : 'Try searching for 14 in the tree. Which branch do you skip first? If you want a challenge, explore what happens when the tree becomes a chain.';
    if (p.section && /complexity/i.test(p.section) && p.level === 2)
      return 'Search cost follows the height of the tree. With seven keys a perfect tree has three levels. A chain of the same seven keys has seven levels. Which shape allows a longer search?';
    if (p.level === 2 && trees && !recursion && !p.section && p.request === 'send')
      return 'With seven keys in a balanced tree, the middle key separates three smaller keys from three larger ones. One comparison leaves at most three candidates, then one. That is why balance helps. How many keys could you visit if all seven formed a single chain?';
    if (p.request === 'example')
      return recursion
        ? 'Trace factorial(3). We need 3 × factorial(2), then 3 × 2 × factorial(1). The call factorial(0) returns 1, so the result is 6. Which call stops the chain?'
        : 'Find 14 in the diagram. Compare with 8, turn right to 10, then turn right again to 14. Which branch did the first comparison let you skip?';
    const examples = recursion
      ? [
          'Imagine opening smaller and smaller boxes. The last one has no box inside. A recursive function also needs a stopping point, called its base case.',
          'For factorial(2), the function asks for factorial(1), then factorial(0). That last call returns 1 immediately. As the calls return, you get 1 × 1 and then 2 × 1. Why does the last call stop?',
          'Try factorial(4). The first step is 4 × factorial(3). Write the next two calls. Which input reaches the base case?',
          'For a nonnegative integer n, every recursive call reduces n by one. After k calls the input is n − k. At k = n the input is zero, so the base case terminates the recursion.',
          'Termination depends on the domain. For n = −1, subtracting 1 moves away from zero. Restrict the input to nonnegative integers and use n as a strictly decreasing measure with a lower bound.',
        ]
      : [
          'Think of a guessing game. If your target is smaller than 8, every number larger than 8 is ruled out. Which way would you go to find 6?',
          'At 8, go left because 6 is smaller. At 3, go right because 6 is larger. Every comparison skips a branch. A balanced tree keeps the two branches roughly equal. What if all the nodes were on the right?',
          'Insert 2, 5, 9 and 15 in that order without rebalancing. The first two comparisons take you right from 2 and right from 5. How many keys do you visit to find 15?',
          'In a perfect binary tree, level i contains 2ⁱ nodes. Counting levels 0 through h gives n = 2ʰ⁺¹ − 1. Rearranging gives h + 1 = log₂(n + 1). A search visits at most one node per level.',
          'The proof assumed a perfect tree. In an AVL tree the minimum node count at height h obeys N(h) = 1 + N(h − 1) + N(h − 2), with N(−1) = 0 and N(0) = 1. This grows at least exponentially, bounding height by O(log n). A chain violates the balance assumption.',
        ];
    return examples[clamp(p.level) - 1];
  }
  window.redeDepth = { plan, evidence, sample, remember };
})();
