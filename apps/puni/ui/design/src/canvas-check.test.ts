import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { puniDesignRules } from '@puni-monorepo/ui-kit';
import { canvasCheckedRules, checkCanvasText } from './canvas-check';

const program = join(import.meta.dir, 'design-check.ts');
const scratch = mkdtempSync(join(tmpdir(), 'puni-design-check-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The rule ids `text`, as an artboard, breaks, in order. */
const idsOf = (text: string, path = 'Board.dc.html') =>
  checkCanvasText(path, text).map(({ rule }) => rule);

/** For each rule the check decides, artboards that break it, each part of the rule at least once. */
const planted: Readonly<Record<string, readonly string[]>> = {
  'no-typed-symbols': ['<p>Next →</p>', '<p title="Owner · admin">Owner</p>', '<p>Saved ✅</p>'],
  'no-decoration': [
    '<div style="background-image: linear-gradient(var(--color-primary), var(--color-accent))"></div>',
    '<style>.a { text-shadow: var(--color-ring); }</style>',
    '<style>.a { filter: blur(4px); }</style>',
    '<style>@keyframes pulse-dot { to { opacity: 0; } }</style>',
  ],
  'theme-colours': [
    '<p style="color: #ff0000">Error</p>',
    '<style>.a { background: rgb(0 0 0); }</style>',
    '<p style="color: red">Error</p>',
    '<p style="color: var(--brand)">Error</p>',
  ],
  'one-typeface': [
    '<p style="font-family: Inter, sans-serif">Title</p>',
    '<style>h1 { font: 600 Georgia; }</style>',
  ],
  'theme-scales': [
    '<div style="padding: 18px"></div>',
    '<style>.a { gap: 0.75rem; border-radius: 10px; }</style>',
    '<p style="font-size: 13px">Small</p>',
    '<p style="line-height: 1.4">Tall</p>',
    '<div style="margin: calc(var(--spacing) * 2 + 3px)"></div>',
  ],
  'kit-icons': ['<button><svg viewBox="0 0 24 24"></svg></button>'],
  'motion-on-change': [
    '<script>new IntersectionObserver(() => {});</script>',
    '<style>.a { animation-timeline: view(); }</style>',
    '<section data-aos="fade-up"></section>',
  ],
  'role-names': ['<style>:root { --surface-quiet: var(--color-muted); }</style>'],
};

/** An artboard that keeps every rule the check decides. */
const clean = [
  '<!doctype html>',
  '<style>',
  '  .card { padding: calc(var(--spacing) * 4); gap: var(--spacing); margin: 0 auto; }',
  '  .card { border-radius: var(--radius-lg); border: 1px solid var(--color-border); }',
  '  .card { color: var(--color-foreground); background: transparent; font-family: var(--font-body); }',
  '  .title { font-size: var(--text-lg); line-height: var(--text-lg--line-height); }',
  '  a:hover { color: var(--color-primary); }',
  '  @media (min-width: 640px) { .card { padding: calc(2 * var(--spacing)); } }',
  '</style>',
  '<!-- a comment may say → and #fff -->',
  '<div class="card" style="padding: 0; background: var(--color-card);">',
  '  <x-import component-from-global-scope="PuniUi.PuniButton">Save</x-import>',
  '</div>',
].join('\n');

test('[p20] the canvas check decides exactly the rules that name canvas-check', () => {
  const naming = puniDesignRules
    .filter(
      ({ enforcement }) => 'checks' in enforcement && enforcement.checks.includes('canvas-check'),
    )
    .map(({ id }) => id);
  expect([...canvasCheckedRules].toSorted()).toEqual(naming.toSorted());
  expect(Object.keys(planted).toSorted()).toEqual(naming.toSorted());
});

test.each(Object.entries(planted))('[p20] a breach of %s is found by its id', (id, boards) => {
  for (const board of boards) {
    const ids = idsOf(board);
    expect([board, ids.length > 0 && ids.some((found) => found === id)]).toEqual([board, true]);
  }
});

test('[p20] an artboard that keeps the rules, and a stylesheet, have no finding', () => {
  expect(checkCanvasText('Board.dc.html', clean)).toEqual([]);
  expect(idsOf('/* → */ .a { gap: var(--spacing); }', 'board.css')).toEqual([]);
  expect(idsOf('.a { padding: 3px; }', 'board.css')).toEqual(['theme-scales']);
});

test('[p20] a finding carries the line it is on', () => {
  expect(checkCanvasText('Board.dc.html', 'one\ntwo\n<p style="padding: 3px">x</p>\n')).toEqual([
    { rule: 'theme-scales', found: 'padding: 3px', line: 3 },
  ]);
});

/** `bun design-check.ts` on `paths` in the scratch directory: its exit code and output. */
function runCheck(paths: readonly string[]) {
  const ran = Bun.spawnSync(['bun', program, '--', ...paths], { cwd: scratch });
  return { code: ran.exitCode, stdout: ran.stdout.toString(), stderr: ran.stderr.toString() };
}

test('[p20] the program prints each finding as path:line: rule-id and exits 1, and 0 when clean', () => {
  mkdirSync(join(scratch, 'canvas/ds/puniui'), { recursive: true });
  writeFileSync(join(scratch, 'canvas/Clean.dc.html'), clean);
  writeFileSync(join(scratch, 'canvas/ds/puniui/tokens.css'), ':root { --color-x: #fff; }');
  writeFileSync(join(scratch, 'Bad.dc.html'), '<p>\n  Next →\n</p>\n');
  expect(runCheck(['canvas'])).toEqual({
    code: 0,
    stdout: 'design-check: 1 canvas file keep every checked design rule\n',
    stderr: '',
  });
  const bad = runCheck(['Bad.dc.html', 'canvas']);
  expect(bad.code).toBe(1);
  expect(bad.stdout.split('\n')).toEqual([
    'Bad.dc.html:2: no-typed-symbols: → breaks it; write plain words, or mount an icon of the kit',
    'design-check: 1 finding in 2 canvas files',
    '',
  ]);
});

test('[p20] a path it cannot read, or with no canvas file, is a named error and nothing is checked', () => {
  mkdirSync(join(scratch, 'empty'), { recursive: true });
  writeFileSync(join(scratch, 'notes.md'), '→');
  for (const [path, says] of [
    ['absent.dc.html', 'puni dash ui design-check cannot read absent.dc.html'],
    ['empty', 'empty holds no canvas file to check'],
    ['notes.md', 'notes.md holds no canvas file to check'],
  ] as const) {
    const ran = runCheck([path]);
    expect([path, ran.code !== 0, ran.stdout, ran.stderr.includes(says)]).toEqual([
      path,
      true,
      '',
      true,
    ]);
  }
});
