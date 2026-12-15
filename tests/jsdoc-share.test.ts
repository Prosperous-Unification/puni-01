import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;

/** The share of production lines that JSDoc should stay under; above it the test warns. */
const jsdocShareTarget = 0.04;

/**
 * The most of the production lines that may be JSDoc; lowering this or the target is free,
 * raising either is the owner's decision.
 */
const jsdocShareLimit = 0.06;

/** Lines of `text` inside a `/** … *\/` block that opens a line, the opening and closing lines included. */
function countJsdocLines(text: string): number {
  let count = 0;
  let inside = false;
  for (const line of text.split('\n')) {
    if (!inside && /^\s*\/\*\*/u.test(line)) inside = true;
    if (inside) count += 1;
    if (inside && line.includes('*/')) inside = false;
  }
  return count;
}

test(`[p30] JSDoc is at most ${String(jsdocShareLimit * 100)}% of production lines`, () => {
  const listed = Bun.spawnSync(['git', 'ls-files', 'libs/*.ts', 'apps/*.ts'], { cwd: root });
  const files = listed.stdout
    .toString()
    .split('\n')
    .filter((path) => path !== '' && !path.endsWith('.test.ts'));
  let lines = 0;
  let jsdoc = 0;
  for (const path of files) {
    const text = readFileSync(join(root, path), 'utf8');
    lines += text.split('\n').filter((line) => line.trim() !== '').length;
    jsdoc += countJsdocLines(text);
  }
  const share = jsdoc / lines;
  console.log(
    `JSDoc: ${String(jsdoc)} of ${String(lines)} production lines (${(share * 100).toFixed(2)}%)`,
  );
  if (share > jsdocShareTarget)
    console.warn(
      `JSDoc is over its ${String(jsdocShareTarget * 100)}% target: cut comments a name, type or test can carry.`,
    );
  assert.ok(
    share <= jsdocShareLimit,
    [
      `JSDoc is ${(share * 100).toFixed(2)}% of production lines, over ${String(jsdocShareLimit * 100)}%.`,
      'fix: cut comments to what a name, type or test cannot say: why, where the reason still binds; a unit or format no name or branded type carries; an invariant the type does not enforce; failure or absence behaviour; a link the reader needs.',
      'Move a unit into a name or branded type and a rule into a test or check; delete a comment that repeats its name. Raising the limit is the owner’s decision.',
    ].join('\n'),
  );
});
