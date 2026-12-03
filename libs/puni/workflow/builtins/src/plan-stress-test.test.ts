import { expect, test } from 'bun:test';
import { recordedSubject } from './plan-stress-test';

const home = '/home/ada';
const roots = [`${home}/.state/worktrees/r`, `${home}/shop-records`, `${home}/shop`];

test.each([
  ['Sell tea', 'Sell tea'],
  ['nav/plans/tea.md', 'nav/plans/tea.md'],
  ['/login is slow', '/login is slow'],
  [`${roots[1] ?? ''}/my notes/tea.md`, 'my notes/tea.md'],
  [`${roots[0] ?? ''}/a plan.md`, 'a plan.md'],
  ['./docs/../tea.md', 'tea.md'],
  [` ${home}/shop/tea.md\n`, 'tea.md'],
  [`${home}/shop-records/nav/plans/tea.md`, 'nav/plans/tea.md'],
  [`${home}/shop-records/..tea.md`, '..tea.md'],
  [`${home}/shop`, '.'],
])('a record holds the subject %p as %p', (subject, text) => {
  expect(recordedSubject(subject, roots)).toEqual({ text });
});

test.each([
  `${home}/shop-other/tea.md`,
  `${home}/my notes/tea.md`,
  '/srv/my notes/tea.md',
  '/srv/my notes',
  '/my tea.md',
  `${home}/shop/../tea.md`,
  '../../../../tea.md',
  '~/tea.md',
  '/srv/tea.md',
  `Follow ${home}/tea.md`,
  `Sell tea\nas ${home}/shop/tea.md says`,
])('a record may not hold the subject %p', (subject) => {
  expect(recordedSubject(subject, roots)).toHaveProperty('problem');
});
