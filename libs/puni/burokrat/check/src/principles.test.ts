import { describe, expect, test } from 'bun:test';
import { principlesCommandBinding } from './principles.command';
import { listBackedPrinciples, principles, ruleBacking } from './principles';
import { ruleIds } from './rule-set.rule';

describe('ruleBacking', () => {
  test('names what every rule backs, and no rule the rule sets lack', () => {
    expect(Object.keys(ruleBacking).sort()).toEqual([...ruleIds]);
  });
});

describe('burokrat principles', () => {
  test('lists the principles in their order, then public and shape, each rule under one', () => {
    const listing = listBackedPrinciples();
    expect(listing.map(({ id }): string => id)).toEqual([
      ...Object.keys(principles),
      'public',
      'shape',
    ]);
    expect(listing.flatMap(({ rules }) => rules).sort()).toEqual([...ruleIds]);
  });

  test('prints each with its title and its rules, and exits 0', () => {
    let printed = '';
    const code = principlesCommandBinding.print(
      [
        { id: 'state', title: 'State, not history', rules: ['docs.type', 'history.date'] },
        { id: 'fail-loudly', title: 'Fail loudly', rules: [] },
      ],
      {
        cwd: '.',
        stdout: (text: string) => {
          printed += text;
        },
        stderr: () => undefined,
      },
      { kind: 'burokrat principles' },
    );
    expect([code, printed]).toEqual([
      0,
      'state: State, not history\n  docs.type, history.date\nfail-loudly: Fail loudly\n  (no repository rule)\n',
    ]);
  });
});
