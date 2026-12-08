import { expect, test } from 'bun:test';
import { recordedSubject } from './stress';

const home = '/home/ada';
const worktree = `${home}/.state/worktrees/r`;
const places = [
  { name: 'code', root: worktree },
  { name: 'records', root: `${home}/shop-records` },
  { name: 'code', root: `${home}/shop` },
] as const;
const there = new Set([
  ...['/', home, worktree, `${home}/shop-records`, `${home}/shop`, `${home}/shop-other`],
  ...[`${home}/shop-records/my notes`, `${home}/shop-records/nav/plans`, `${home}/my notes`],
  ...['/srv', '/srv/my notes'],
]);
const recorded = (subject: string) => recordedSubject(subject, places, (path) => there.has(path));

test.each([
  ['Sell tea', 'Sell tea'],
  ['nav/plans/tea.md', 'nav/plans/tea.md'],
  ['/login is slow', '/login is slow'],
  ['/login and /logout are slow', '/login and /logout are slow'],
  ['/login/reset.json is slow', '/login/reset.json is slow'],
  ['/login', '/login'],
  ['./the/old/way is slow', './the/old/way is slow'],
  [`${home}/shop-records/my notes/tea.md`, 'records: my notes/tea.md'],
  [`${worktree}/a plan.md`, 'code: a plan.md'],
  ['./docs/../tea.md', 'code: tea.md'],
  [` ${home}/shop/tea.md\n`, 'code: tea.md'],
  [`${home}/shop-records/nav/plans/tea.md`, 'records: nav/plans/tea.md'],
  [`${home}/shop-records/..tea.md`, 'records: ..tea.md'],
  [`${home}/shop`, 'code: .'],
])('[p20] a record holds the subject %p as %p', (subject, text) => {
  expect(recorded(subject)).toEqual({ text });
});

test.each([
  `${home}/shop-other/tea.md`,
  `${home}/my notes/tea.md`,
  '/srv/my notes/tea.md',
  '/srv/my notes',
  `${home}/shop/../tea.md`,
  `${home}/shop/gone/tea.md`,
  '../../../tea.md',
  '~/tea.md',
  '/srv/tea.md',
  `Follow ${home}/tea.md`,
  `Sell tea\nas ${home}/shop/tea.md says`,
])('[p20] a record may not hold the subject %p', (subject) => {
  expect(recorded(subject)).toHaveProperty('problem');
});
