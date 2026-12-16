import { expect, test } from 'bun:test';

const root = new URL('../', import.meta.url).pathname;

test('[p20] a failing gate part ends with the remedies and the owner-only line', () => {
  const child = Bun.spawnSync(['bun', 'scripts/workspace.ts', 'gate', 'gate:no-such-part'], {
    cwd: root,
    env: {
      ...process.env,
      CLAUDECODE: '0',
      AGENT: '0',
      PUNI_GATE_NESTED: '0',
      PUNI_GATE_CAPTURE: '1',
    },
  });
  const stderr = child.stderr.toString();
  expect(child.exitCode).not.toBe(0);
  expect(child.stdout.toString()).toContain('gate: starting gate:no-such-part');
  expect(stderr).toContain('gate: gate:no-such-part failed.');
  expect(stderr).toContain('--output-style=static');
  expect(stderr).toContain('which only the owner decides');
});

test('[p30] a gate inside a gate prints the remedies once', () => {
  const child = Bun.spawnSync(['bun', 'scripts/workspace.ts', 'gate', 'gate:no-such-part'], {
    cwd: root,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0', PUNI_GATE_NESTED: '1' },
  });
  expect(child.exitCode).not.toBe(0);
  expect(child.stderr.toString()).not.toContain('failed.');
});
