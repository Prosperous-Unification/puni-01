import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;

/**
 * The most of the production lines that may be JSDoc. A comment holds only what a name, a type or
 * a test cannot say (wiki/concepts/comments.md); lowering this is free, raising it is the
 * owner's decision.
 */
const jsdocShareLimit = 0.02;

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
  expect(share).toBeLessThanOrEqual(jsdocShareLimit);
});
