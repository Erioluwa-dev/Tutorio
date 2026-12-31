// Exam source coverage and submitted evidence with a simulated desktop bridge.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const url = 'https://rede.test/rede.html';
const screenshots = process.env.REDE_SCREENSHOTS;
const coverageModes = ['ready', 'partial', 'empty', 'locked'];
let mode = 'ready';
let calls = [];

const view = () => ({
  topic: 'Algorithms', familiarity: 'some', universityLevel: 'undergraduate', syllabus: '', examDate: null,
  targetPercent: 70, preparedness: 30, hoursPerWeek: 4, images: [], roadmap: [], notesPdfReady: false,
  concepts: [{
    id: 'c1', title: 'Trees', summary: 'Tree basics.', body: 'A tree has nodes.', bodyMath: [], inlineMath: [],
    formulas: [], example: '', diagrams: [], exampleMath: [], exampleInlineMath: [], practiceDirection: '',
    source: '', mastery: 'developing', reviewAt: null, attemptCount: 0,
    assessmentOptions: [{ kind: 'quiz', count: 5 }, { kind: 'mock', count: 5 }],
  }],
  activities: [{
    id: 'a1', conceptId: 'c1', kind: 'quiz', title: 'Tree quiz', instructions: 'Answer the question.',
    format: 'written', allowedHelp: false, durationMinutes: null, rubric: [], questionCount: 1,
    questions: [{ id: 'q1', prompt: 'What is a root?', points: 2, choices: [], diagramSvg: null,
      evidence: [{ sourceId: 's1', revision: 1, position: 0, title: '<Guide>', section: 'Roots' }] }],
  }],
  attempts: [{
    id: 'at1', activityId: 'a1', status: 'submitted', startedAt: '2026-01-01T10:00:00Z', deadline: null,
    answers: [{ questionId: 'q1', text: 'The first node.', images: [] }], assisted: false, score: 2, maxScore: 2,
    feedback: [{ questionId: 'q1', verdict: 'correct', points: 2, maxPoints: 2, message: 'Correct.' }],
  }],
  next: { activityId: null, conceptId: 'c1', roadmapSubtopic: null, title: 'Trees', description: 'Review trees.' },
});

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route('**/*', (route) => {
      const file = new URL(route.request().url());
      if (file.origin !== 'https://rede.test') return route.abort();
      return route.fulfill({ path: path.join(__dirname, '../ui', file.pathname) });
    });
    await page.addInitScript(() => {
      if (window.parent !== window) return;
      window.__examCalls = [];
      window.__examMode = 'ready';
      window.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (name, args = {}) => {
        window.__examCalls.push({ name, args });
        if (name === 'list_courses') return [{ id: 'course1', title: 'Algorithms' }];
        if (name === 'rede_workspace_open') return { revision: 1, imported: true, root: null, studies: {} };
        if (name === 'rede_workspace_save') return { revision: args.revision + 1 };
        if (name === 'council_view') return { lead: 'codex', checker: 'codex', agents: [{ id: 'codex', mode: 'automatic' }], approvals: [] };
        if (name === 'rede_agent_models') return [];
        if (name === 'study_today' || name === 'today_reminders' || name === 'council_pending') return [];
        if (name === 'study_view') return window.__examView;
        if (name === 'rede_exam_coverage') {
          if (window.__examMode === 'slow') {
            await new Promise((done) => { window.__releaseCoverage = done; });
            return { title: 'STALE', ready: true, topics: [{ topic: 'Stale topic', passages: 9, sources: 9, missing: false }] };
          }
          if (window.__examMode === 'locked') throw Error('A timed mock is locked while another mock is active.');
          if (window.__examMode === 'empty') return { title: 'Coverage', ready: false, topics: [
            { topic: 'Roots', passages: 0, sources: 0, missing: true }, { topic: 'Leaves', passages: 0, sources: 0, missing: true },
          ] };
          if (window.__examMode === 'partial') return { title: 'Coverage', ready: false, topics: [
            { topic: 'Roots', passages: 2, sources: 1, missing: false }, { topic: 'Leaves', passages: 0, sources: 0, missing: true },
          ] };
          return { title: 'Coverage', ready: true, topics: [
            { topic: 'Roots', passages: 2, sources: 1, missing: false }, { topic: 'Leaves', passages: 1, sources: 1, missing: false },
          ] };
        }
        if (name === 'study_action') return window.__examView;
        if (name === 'rede_citation_open') return { status: 'changed', title: '<Guide>', section: 'Roots', text: '<img src=x onerror=alert(1)> original passage' };
        return null;
      } } };
      window.__examView = {
        topic: 'Algorithms', familiarity: 'some', universityLevel: 'undergraduate', syllabus: '', examDate: null,
        targetPercent: 70, preparedness: 30, hoursPerWeek: 4, images: [], roadmap: [], notesPdfReady: false,
        concepts: [{ id: 'c1', title: 'Trees', summary: 'Tree basics.', body: 'A tree has nodes.', bodyMath: [], inlineMath: [], formulas: [], example: '', diagrams: [], exampleMath: [], exampleInlineMath: [], practiceDirection: '', source: '', mastery: 'developing', reviewAt: null, attemptCount: 0, assessmentOptions: [{ kind: 'quiz', count: 5 }, { kind: 'mock', count: 5 }] }],
        activities: [{ id: 'a1', conceptId: 'c1', kind: 'quiz', title: 'Tree quiz', instructions: 'Answer the question.', format: 'written', allowedHelp: false, durationMinutes: null, rubric: [], questionCount: 1, questions: [{ id: 'q1', prompt: 'What is a root?', points: 2, choices: [], diagramSvg: null, evidence: [{ sourceId: 's1', revision: 1, position: 0, title: '<Guide>', section: 'Roots' }] }] }],
        attempts: [{ id: 'at1', activityId: 'a1', status: 'submitted', startedAt: '2026-01-01T10:00:00Z', deadline: null, answers: [{ questionId: 'q1', text: 'The first node.', images: [] }], assisted: false, score: 2, maxScore: 2, feedback: [{ questionId: 'q1', verdict: 'correct', points: 2, maxPoints: 2, message: 'Correct.' }] }],
        readiness: { percent: 0, targetPercent: 70, covered: 0, total: 1, examDate: null, exam: null },
        next: { activityId: null, conceptId: 'c1', roadmapSubtopic: null, title: 'Trees', description: 'Review trees.' },
      };
    });
    await page.goto(url);
    await page.waitForSelector('#shell:not([inert])');
    await page.evaluate(() => window.redeCourseOpen('course1', 'study'));
    const frame = page.frameLocator('#course-frame');
    await frame.locator('#study-concepts .study-note-card').waitFor();
    const callsBefore = async () => page.evaluate(() => window.__examCalls.slice());
    const showCoverage = async (label) => {
      await frame.locator('#tab-study').click();
      await frame.locator('#study-concepts button', { hasText: label }).click();
      await frame.locator('#assessment-generation-dialog[open]').waitFor();
      await frame.locator('#assessment-coverage article').first().waitFor();
    };

    await showCoverage('Generate practice quiz');
    assert.match(await frame.locator('#assessment-coverage').innerText(), /2 excerpts · 1 source/);
    assert.equal(await frame.locator('#assessment-generation-confirm').isVisible(), true);
    await frame.locator('#assessment-generation-confirm').focus();
    await frame.locator('#assessment-generation-confirm').press('Enter');
    await frame.locator('#study-status').waitFor();
    let calls = await callsBefore();
    assert.deepEqual(calls.find((call) => call.name === 'study_action').args.action, { type: 'generate_assessment', conceptId: 'c1', assessment: 'quiz' });

    await frame.locator('#assessment-generation-dialog').evaluate((dialog) => dialog.close());
    await page.evaluate(() => { window.__examMode = 'partial'; window.__examCalls = []; });
    await showCoverage('Generate timed mock');
    assert.match(await frame.locator('#assessment-coverage').innerText(), /Missing material/);
    assert.match(await frame.locator('#assessment-coverage').innerText(), /Sources control in this course’s chat/);
    assert.equal(await frame.locator('#assessment-generation-confirm').isVisible(), false);
    await frame.getByRole('button', { name: 'Continue with shorter paper' }).click();
    // The backend shrinks a shorter paper, so the screen must not promise the full question count.
    assert.equal(await frame.locator('#assessment-generation-confirm').innerText(), 'Generate shorter paper');
    assert.doesNotMatch(await frame.locator('#assessment-generation-title').innerText(), /\d/);
    await frame.locator('#assessment-generation-confirm').focus();
    await frame.locator('#assessment-generation-confirm').press('Enter');
    calls = await callsBefore();
    assert.deepEqual(calls.find((call) => call.name === 'study_action').args.action, { type: 'generate_assessment', conceptId: 'c1', assessment: 'mock', topics: ['Roots'] });

    await frame.locator('#assessment-generation-dialog').evaluate((dialog) => dialog.close());
    await page.evaluate(() => { window.__examMode = 'empty'; window.__examCalls = []; });
    await showCoverage('Generate practice quiz');
    assert.equal(await frame.locator('#assessment-generation-confirm').isVisible(), false);
    assert.doesNotMatch(await frame.locator('#assessment-coverage').innerText(), /Continue with shorter paper/);

    // Coverage that arrives after its dialog closed must not fill in the next dialog.
    await frame.locator('#assessment-generation-dialog').evaluate((dialog) => dialog.close());
    await page.evaluate(() => { window.__examMode = 'slow'; });
    await frame.locator('#tab-study').click();
    await frame.locator('#study-concepts button', { hasText: 'Generate practice quiz' }).click();
    await page.waitForFunction(() => window.__releaseCoverage);
    await frame.locator('#assessment-generation-cancel').click();
    await page.evaluate(() => { window.__examMode = 'partial'; });
    await showCoverage('Generate timed mock');
    await page.evaluate(() => window.__releaseCoverage());
    await page.waitForTimeout(100);
    assert.doesNotMatch(await frame.locator('#assessment-generation-dialog').innerText(), /stale/i);
    assert.equal(await frame.locator('#assessment-generation-confirm').isVisible(), false);

    await frame.locator('#assessment-generation-dialog').evaluate((dialog) => dialog.close());
    await page.evaluate(() => { window.__examMode = 'locked'; window.__examCalls = []; });
    await frame.locator('#tab-study').click();
    await frame.locator('#study-concepts button', { hasText: 'Generate timed mock' }).click();
    await frame.locator('#assessment-generation-detail', { hasText: 'locked' }).waitFor();
    assert.equal(await frame.locator('#assessment-generation-detail').innerText(), 'A timed mock is locked while another mock is active.');

    await frame.locator('#assessment-generation-dialog').evaluate((dialog) => dialog.close());
    await frame.locator('#tab-assessments').click();
    await frame.getByRole('button', { name: 'View results' }).click();
    await frame.locator('#assessment-results').waitFor();
    assert.equal(await frame.getByRole('button', { name: /Based on:/ }).count(), 1);
    await frame.getByRole('button', { name: /Based on:/ }).click();
    assert.match(await frame.locator('#assessment-results').innerText(), /This source changed/);
    assert.match(await frame.locator('#assessment-results').innerText(), /<img src=x onerror=alert\(1\)> original passage/);
    assert.equal(await frame.locator('#assessment-results img').count(), 0);
    calls = await callsBefore();
    assert.deepEqual(calls.find((call) => call.name === 'rede_citation_open').args, { courseId: 'course1', sourceId: 's1', revision: 1, position: 0 });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await frame.locator('body').evaluate((body) => body.scrollWidth > innerWidth + 1);
      assert.equal(overflow, false, `course view overflows at ${width}px`);
      if (screenshots) await frame.locator('#assessment-results').screenshot({ path: path.resolve(__dirname, '../../../docs/rede', `exam-sources-${width}.png`) });
    }
    // Hold each generation request while the learner uses other parts of the app.
    await page.evaluate(() => {
      const original = window.__TAURI__.core.invoke;
      const other = structuredClone(window.__examView);
      other.concepts[0].title = 'Linear algebra';
      window.__TAURI__.core.invoke = async (name, args = {}) => {
        if (name === 'list_courses') return [{ id: 'course1', title: 'Algorithms' }, { id: 'course2', title: 'Math' }];
        if (name === 'study_view' && args.courseId === 'course2') return other;
        if (name === 'study_action' && ['plan_roadmap', 'generate', 'build_study_pack'].includes(args.action.type)) {
          window.__heldAction = args;
          return new Promise((resolve, reject) => {
            window.__finishGuide = (error) => {
              delete window.__heldAction;
              if (error) return reject(error);
              const updated = structuredClone(window.__examView);
              if (args.action.type === 'plan_roadmap') {
                updated.roadmap = [{ title: 'Graphs', generated: false, subtopics: ['Paths'] }];
              } else {
                updated.roadmap[0].generated = true;
                updated.roadmap[0].conceptId = 'c2';
                updated.concepts.push({ ...updated.concepts[0], id: 'c2', title: 'Graphs' });
              }
              window.__examView = updated;
              resolve(updated);
            };
          });
        }
        return original(name, args);
      };
    });
    await frame.locator('#tab-study').click();
    await frame.locator('#toggle-study-setup').click();
    await frame.locator('#study-plan-roadmap').click();
    await page.waitForFunction(() => window.__heldAction?.action.type === 'plan_roadmap');
    await frame.locator('#tab-assessments').click();
    await frame.locator('#assessment-results').waitFor();
    await page.evaluate(() => window.__finishGuide());
    await frame.locator('#guide-status', { hasText: 'roadmap is ready' }).waitFor({ state: 'attached' });
    assert.ok(await frame.locator('#assessment-results').isVisible());
    await frame.locator('#tab-study').click();
    await frame.getByRole('button', { name: 'Generate guide', exact: true }).click();
    await page.waitForFunction(() => window.__heldAction?.action.subtopic === 'Graphs');
    assert.ok(await frame.locator('#roadmap-generate-next').isDisabled());
    await frame.locator('#course-exit').click();
    await page.waitForSelector('#course-workbench', { state: 'hidden' });
    await page.fill('#question', 'Keep this draft');
    await page.evaluate(() => window.redeCourseOpen('course2', 'study'));
    await frame.locator('#study-concepts h3', { hasText: 'Linear algebra' }).waitFor();
    assert.ok(await frame.locator('#toggle-study-setup').isEnabled());
    await page.evaluate(() => window.__finishGuide());
    await frame.locator('#tab-readiness').click();
    await frame.locator('#tab-study').click();
    assert.equal(await frame.locator('#study-concepts h3').first().innerText(), 'Linear algebra');
    await frame.locator('#course-exit').click();
    await page.waitForSelector('#course-workbench', { state: 'hidden' });
    assert.equal(await page.inputValue('#question'), 'Keep this draft');
    await page.evaluate(() => window.redeCourseOpen('course1', 'study'));
    await frame.locator('#study-concepts h3', { hasText: 'Graphs' }).waitFor();
    await frame.locator('#study-concepts button', { hasText: 'Make study pack' }).first().click();
    await page.waitForFunction(() => window.__heldAction?.action.type === 'build_study_pack');
    await frame.locator('#tab-readiness').click();
    await page.evaluate(() => window.__finishGuide('Generation failed'));
    await frame.locator('#tab-study').click();
    await frame.locator('#guide-status', { hasText: 'Generation failed' }).waitFor();
    assert.ok(await frame.locator('#roadmap-replan').isEnabled());
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
