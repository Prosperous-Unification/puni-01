import { expect, test } from 'bun:test';
import { resolvedValue } from './token-values';

test('[p20] a var() with a declared token ignores a fallback that holds a var() of its own', () => {
  const values = new Map([
    ['--radius', '4px'],
    ['--radius-card', 'var(--radius, var(--absent))'],
  ]);
  expect(resolvedValue('--radius-card', values)).toBe('4px');
});

test('[p20] a var() of no declaration comes to its fallback, calls in it resolved', () => {
  const values = new Map([
    ['--radius', '4px'],
    ['--radius-card', 'calc(var(--absent, var(--radius)) * 2)'],
  ]);
  expect(resolvedValue('--radius-card', values)).toBe('8px');
});
