import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'ui/styles.css'), 'utf8');
const html = readFileSync(path.join(root, 'ui/index.html'), 'utf8');

test('embedded course loads its theme resolver and variables before stylesheets', () => {
  const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1];
  assert.ok(head, 'index.html has a head');
  const themeScript = head.indexOf('<script src="rede-theme.js"></script>');
  const themeCss = head.indexOf('<link rel="stylesheet" href="rede-theme.css">');
  const firstStyle = head.indexOf('<link rel="stylesheet"');
  assert.ok(themeScript >= 0, 'theme resolver is in the head');
  assert.equal(firstStyle, themeCss, 'shared theme CSS is the first stylesheet');
  assert.ok(themeScript < firstStyle, 'theme resolver precedes every stylesheet');
});

test('course styles use the resolved theme and shared palette aliases', () => {
  assert.doesNotMatch(styles, /prefers-color-scheme/);
  for (const [alias, shared] of Object.entries({
    '--white': '--surface', '--sidebar': '--rail', '--forest': '--accent',
    '--forest-hover': '--accent-text', '--on-forest': '--on-accent',
    '--button-line': '--control', '--field-line': '--control',
    '--current-bg': '--active', '--hover-soft': '--soft', '--hover-button': '--soft',
    '--heading': '--ink', '--pen': '--ink', '--danger-ink': '--error',
    '--error-ink': '--error', '--warn-ink': '--warning', '--figure-paper': '--picture',
    '--scrim': '--overlay'
  })) assert.match(styles, new RegExp(`${alias}: var\\(${shared}\\)`));
  assert.match(styles, /\.formula-svg\s*\{\s*filter:\s*var\(--math-filter\)/);
});

test('course stylesheet has no literal colour values', () => {
  const withoutComments = styles.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(withoutComments, /#[\da-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\s*\(/i);
});
