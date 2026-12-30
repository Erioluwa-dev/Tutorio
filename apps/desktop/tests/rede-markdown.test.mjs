import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

const window = {};
vm.runInNewContext(readFileSync(new URL('../ui/rede-markdown.js', import.meta.url), 'utf8'), { window });
const render = (text, options) => window.redeMarkdown.render(text, options);

test('renders inline formatting, headings, paragraphs, and fenced code', () => {
  assert.equal(render('# Main\n### Small\nA **bold** and *soft* `code` line'), '<h3>Main</h3><h4>Small</h4><p>A <strong>bold</strong> and <em>soft</em> <code>code</code> line</p>');
  assert.equal(render('```js\nconst x = "<";\n```'), '<pre><code>const x = &quot;&lt;&quot;;</code></pre>');
  assert.equal(render('```\nunfinished <b>'), '<pre><code>unfinished &lt;b&gt;</code></pre>');
  assert.equal(render('Title\nnext line'), '<p>Title</p><p>next line</p>');
  assert.equal(render('**unfinished and `unfinished'), '<p>**unfinished and `unfinished</p>');
  assert.equal(render('**inline**', { inline: true }), '<strong>inline</strong>');
});

test('renders ordered and nested unordered lists', () => {
  assert.equal(render('- one\n  - child\n- two\n1. three\n2. four'), '<ul><li>one<ul><li>child</li></ul></li><li>two</li></ul><ol><li>three</li><li>four</li></ol>');
});

test('renders aligned tables in a scrolling wrapper and leaves a streamed half table as text', () => {
  assert.equal(render('| Name | Count |\n| :---: | ---: |\n| Ada | 2 |'), '<div class="rm-table-wrap"><table class="rm-table"><thead><tr><th class="align-center">Name</th><th class="align-end">Count</th></tr></thead><tbody><tr><td class="align-center">Ada</td><td class="align-end">2</td></tr></tbody></table></div>');
  assert.equal(render('| Name | Count |'), '<p>| Name | Count |</p>');
});

test('renders quotes, callouts, dividers, and inline or display maths', () => {
  assert.match(render('> A note'), /<blockquote><p>A note<\/p><\/blockquote>/);
  assert.match(render('> [!TIP] Hint\n> Keep trying'), /data-callout="tip"/);
  assert.equal(render('---\n$x^2$\n$$\nx + 1\n$$'), '<hr><p><span class="rm-math" data-math="x^2">x^2</span></p><div class="rm-math rm-block" data-math="x + 1">x + 1</div>');
  assert.equal(render('$5 and $10'), '<p>$5 and $10</p>');
  assert.match(render('$$x+y$$'), /class="rm-math rm-block" data-math="x\+y"/);
});

test('allows safe links and image data while escaping unsafe markup and destinations', () => {
  assert.equal(render('[site](https://example.test/a?x="q") [mail](mailto:a@example.test) [bad](javascript:alert(1))'), '<p><a href="https://example.test/a?x=&quot;q&quot;" data-external rel="noopener noreferrer" target="_blank">site</a> mail bad</p>');
  assert.equal(render('![pic](data:image/png;base64,AAAA) ![alt" onerror="x](https://example.test/i.png)'), '<p><img class="rm-image" src="data:image/png;base64,AAAA" alt="pic" loading="lazy"> <a href="https://example.test/i.png" data-external rel="noopener noreferrer" target="_blank">alt&quot; onerror=&quot;x</a></p>');
  assert.equal(render('![vector](data:image/svg+xml;base64,PHN2Zz4=)'), '<p>vector</p>');
  assert.equal(render('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});

test('handles 200 KB of hostile delimiter runs quickly', () => {
  const input = '*'.repeat(40000) + '$'.repeat(40000) + '['.repeat(40000) + '|'.repeat(40000) + '`'.repeat(40000);
  const start = performance.now();
  const output = render(input);
  assert.ok(performance.now() - start < 200, `render took ${performance.now() - start}ms`);
  assert.ok(output.length > input.length);
});

test('keeps maths that starts with a number, both maths styles, and prices as text', () => {
  assert.match(render('So $3 \\times 4 = 12$ here'), /data-math="3 \\times 4 = 12"/);
  assert.match(render('Use \\(a+b\\) now'), /data-math="a\+b"/);
  assert.match(render('\\[\nx = 2\n\\]'), /rm-block" data-math="x = 2"/);
  assert.match(render('$$x = 1\n+ 2$$'), /rm-block" data-math="x = 1\n\+ 2"/);
  assert.equal(render('from $5-$10 each'), '<p>from $5-$10 each</p>');
  assert.equal(render('$$\nx + 1'), '<p>$$</p><p>x + 1</p>');
});

test('numbered steps keep counting across blank lines and text between them', () => {
  assert.equal(render('1. a\n\n2. b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(render('1. a\nwhy\n2. b'), '<ol><li>a</li></ol><p>why</p><ol start="2"><li>b</li></ol>');
});

test('display maths closes at the first delimiter and preserves following text', () => {
  assert.equal(render('$$E=mc^2$$.\n$$x$$ then words\n$$y$$'), '<div class="rm-math rm-block" data-math="E=mc^2">E=mc^2</div><p>.</p><div class="rm-math rm-block" data-math="x">x</div><p>then words</p><div class="rm-math rm-block" data-math="y">y</div>');
  assert.equal(render('$$unfinished $x\nordinary words'), '<p>$$unfinished $x</p><p>ordinary words</p>');
});
test('mailto destinations are plain text for links and images', () => {
  assert.equal(render('[email](mailto:a@example.test) ![contact](mailto:b@example.test)'), '<p>email contact</p>');
});

test('unclosed maths and numbered references leave later text alone', () => {
  assert.equal(render('$$oops\n\nReal words.\n\n$$y$$'), '<p>$$oops</p><p>Real words.</p><div class="rm-math rm-block" data-math="y">y</div>');
  assert.doesNotMatch(render('\\[1\\] Smith, 2020'), /rm-block/);
  assert.match(render('\\[x = 2\\]'), /rm-block/);
});
