import { expect, test } from 'bun:test';

const root = new URL('../', import.meta.url).pathname;

/** The merges of the JSDoc pass (#196–#203), each of which may change comments and nothing else. */
const commentOnlyMerges = [
  '6ef40322abe77bc9fde713b8dcade462e70f55c6',
  'a916983739eb5669098b0063daebd153a7e306da',
  '40705a541c257f89fe3e3c02fb157606d2444414',
  '153f63d4c83fdcca98d601bb4a7b04db27f73a3f',
  '635bf7489fcb3ed5f98137f4ac2a088b9839cc92',
  '7c1c24dab6b1405802fd787cd6fa421613f7a323',
  '0b1d27b0513aa615655936ffe347057c85f3a2b0',
  '44715d1f07f19b9fef1aa406d888e18e8f0f0868',
];

function git(...args: readonly string[]): string {
  const child = Bun.spawnSync(['git', ...args], { cwd: root });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString();
}

/** `text` without whole-line `/** … *\/` blocks, whole-line `//` comments and all whitespace. */
function codeOf(text: string): string {
  const kept: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (!inside && /^\s*\/\*\*/u.test(line)) inside = true;
    if (inside) {
      if (line.includes('*/')) inside = false;
      continue;
    }
    if (!/^\s*\/\//u.test(line)) kept.push(line);
  }
  return kept.join('').replace(/\s+/gu, '');
}

test.each(commentOnlyMerges)('[p30] the comment pass merge %s changed comments only', (merge) => {
  const changed = git('diff', '--name-only', `${merge}^1`, merge, '--', '*.ts')
    .split('\n')
    .filter((path) => path !== '');
  const altered = changed.filter(
    (path) => codeOf(git('show', `${merge}^1:${path}`)) !== codeOf(git('show', `${merge}:${path}`)),
  );
  expect(changed.length).toBeGreaterThan(0);
  expect(altered).toEqual([]);
});
