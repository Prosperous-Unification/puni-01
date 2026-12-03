import { expect, test } from 'bun:test';
import { uncitable } from './inspect-sources';

const path = 'nav/plans/2031-04-01-a.md';
const digest = 'a'.repeat(64);

test.each([
  [`Serve tea, as ${path} says.`, path, true],
  [`Serve tea (see https://example.com/r/blob/main/${path}).`, path, true],
  ['Serve tea.', path, false],
  [`Serve tea, as ${path}.old says.`, path, false],
  [`Serve tea, as old-${path} says.`, path, false],
  [`Serve tea, as ${path} says.`, 'nav/plans', false],
])('of the goal %j, the record %s may be cited: %p', (goal, at, may) => {
  expect(uncitable({ goal, reconciles: [], supersedes: [] }, [{ kind: 'record', at }])).toEqual(
    may ? [] : [at],
  );
});

test('the plans to reconcile and the records replaced may be cited, and what is no record is not judged', () => {
  const old = 'nav/inspections/2031-04-01-a.md';
  const supersedes = [{ path: old, digest }];
  const document = { goal: 'Serve tea.', reconciles: [{ path, digest }], supersedes };
  expect(uncitable(document, [{ kind: 'record', at: old }])).toEqual([]);
  expect(uncitable(document, [{ kind: 'record', at: path }])).toEqual([]);
  expect(uncitable(document, [{ kind: 'file', at: 'README.md' }])).toEqual([]);
});
