// Isolated preview. Only these illustrative passages are searched.
const passages = [
  [
    'lecture',
    'Lecture 4 · p. 12',
    'Search cost depends on height. A balanced binary search tree has logarithmic height. A skewed tree can form a chain, so a failed lookup may visit every node.',
  ],
  [
    'lecture',
    'Lecture 4 · p. 14',
    'In-order traversal visits the left subtree, then the root, then the right subtree. For a binary search tree with distinct keys, this gives ascending order.',
  ],
  [
    'past',
    '2024 exam · Q3',
    'Search cost · Insert the values 4, 8, 12, 16 in order. Trace a failed lookup and justify the number of comparisons.',
  ],
  [
    'past',
    '2024 exam · Q5',
    'In-order traversal · Sketch a tree from a short insertion sequence, then list the keys in the order visited.',
  ],
  [
    'personal',
    'My notes · Revision',
    'Search cost · Remember to check whether the question says the tree is balanced.',
  ],
  ['personal', 'My notes · Traversal', 'In-order traversal · Think left, root, right.'],
];
const lessons = {
  cost: {
    query: ['search cost', 'failed lookup', 'height'],
    teaching:
      'A search follows one path. In a balanced tree the path is short. With ascending insertions and no rebalancing, the path can include every node.',
    question:
      'Insert 2, 5, 9, 15, 21 into an empty binary search tree without rebalancing. How many stored keys do you compare with 24 before deciding it is absent?',
    choices: ['3 keys', '4 keys', '5 keys'],
    answer: 2,
    feedback:
      'The keys form one rightward chain. The search compares 24 with 2, 5, 9, 15 and 21 before reaching an empty child.',
  },
  traversal: {
    query: ['in-order traversal', 'left subtree', 'ascending'],
    teaching:
      'The root sits between the smaller keys on the left and larger keys on the right. Visiting each subtree the same way puts the keys in order.',
    question: 'Insert 12, 4, 15, 7 into an empty binary search tree. Which list is its in-order traversal?',
    choices: ['4, 7, 12, 15', '12, 4, 7, 15', '7, 4, 15, 12'],
    answer: 0,
    feedback: 'Visit 4 and its right child 7, then the root 12, then 15.',
  },
};
const shortQuestions = {
  cost: {
    question:
      'A skewed binary search tree has n keys. How many keys can an unsuccessful search visit in the worst case?',
    choices: ['1', 'log₂ n', 'n'],
    answer: 2,
    feedback: 'A skewed tree can form a chain. A search may have to compare with all n keys.',
  },
  traversal: {
    question: 'Which traversal returns sorted keys in a binary search tree?',
    choices: ['In-order', 'Pre-order', 'Post-order'],
    answer: 0,
    feedback: 'In-order traversal visits the smaller keys, the root and then the larger keys.',
  },
};
let attempt;
const $ = (id) => document.getElementById(id);
let source;
function render() {
  const topic = lessons[$('objective').value];
  const matches = passages
    .filter(([id]) => $(id).checked)
    .map(([id, title, text]) => ({
      id,
      title,
      text,
      score: topic.query.filter((term) => text.toLowerCase().includes(term)).length,
    }))
    .filter((p) => p.score)
    .sort((a, b) => b.score - a.score);
  source = matches.find((p) => p.id === 'lecture');
  $('start').disabled = !source;
  $('status').textContent = source
    ? 'Ready for one practice item. ' +
      ($('past').checked ? 'The past paper guides the question style.' : 'Use the default question format.')
    : 'No approved factual source. Select Lecture 4 before building this question.';
  $('evidence').innerHTML = '<h2>Retrieved passages · ' + matches.length + '</h2>';
  for (const p of matches) {
    const item = document.createElement('article');
    item.id = p.id + '-passage';
    item.tabIndex = -1;
    const excerpt = p.text.replace(
      new RegExp(topic.query.join('|'), 'gi'),
      (match) => '<mark>' + match + '</mark>',
    );
    item.innerHTML = '<b>' + p.title + '</b><p>' + excerpt + '</p>';
    $('evidence').append(item);
  }
  $('evidence').insertAdjacentHTML(
    'beforeend',
    source
      ? '<aside><b>How the tutor could explain it</b><p>' +
          topic.teaching +
          '</p><button class="link">Read ' +
          source.title +
          ' ↗</button></aside>'
      : '<aside>There is no lecture evidence for this topic in the selected material. A past paper or personal note alone cannot support an exam item.</aside>',
  );
}
$('scope').onchange = render;
$('start').onclick = () => {
  if (!source) return;
  const topic = (attempt = ($('past').checked ? lessons : shortQuestions)[$('objective').value]);
  $('paper').innerHTML =
    '<h2>Practice question</h2><p>' +
    topic.question +
    '</p>' +
    topic.choices
      .map((s, i) => '<button class="answer-choice" data-choice="' + i + '">' + s + '</button>')
      .join('');
  $('attempt').showModal();
};
document.addEventListener('click', (event) => {
  if (event.target.matches('.link')) {
    $('attempt').close();
    $('lecture-passage').focus();
  }
  if (!event.target.matches('[data-choice]')) return;
  const topic = attempt;
  const correct = Number(event.target.dataset.choice) === topic.answer;
  $('paper').innerHTML =
    '<h2>' +
    (correct ? 'Correct' : 'Review the answer') +
    '</h2><b>' +
    topic.choices[topic.answer] +
    '</b><p>' +
    topic.feedback +
    '</p><button class="link">Read ' +
    source.title +
    ' ↗</button>';
});
render();
