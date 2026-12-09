import { describe, expect, test } from 'bun:test';
import { principlesCommandBinding } from './principles.command';
import {
  formatBrokenPrinciples,
  listBackedPrinciples,
  principles,
  ruleBacking,
} from './principles';
import { ruleIds } from './rule-set.rule';

describe('[p20] ruleBacking', () => {
  test('names what every rule backs, and no rule the rule sets lack', () => {
    expect(Object.keys(ruleBacking).sort()).toEqual([...ruleIds]);
  });
});

describe('[p20] burokrat principles', () => {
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
        {
          id: 'state',
          title: 'State, not history',
          rules: ['docs.type', 'history.date'],
          lintRules: [],
        },
        { id: 'fail-loudly', title: 'Fail loudly', rules: [], lintRules: ['puni/named-failure'] },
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
      'state: State, not history\n  docs.type, history.date\nfail-loudly: Fail loudly\n  (no repository rule)\n  lint: puni/named-failure\n',
    ]);
  });
});

describe('[p30] formatBrokenPrinciples', () => {
  test('names each principle the broken rules back once, in its order, and skips ids no rule set holds', () => {
    expect(
      formatBrokenPrinciples([
        'links.resolve',
        'repository.root',
        'docs.type',
        'docs.words',
        'links.resolve',
      ]),
    ).toBe(
      'breaks state (State, not history): docs.type\nbreaks one-home (One home for every fact): docs.words, links.resolve\n',
    );
  });

  test('prints nothing when no finding names a rule', () => {
    expect(formatBrokenPrinciples(['repository.root'])).toBe('');
  });
});
