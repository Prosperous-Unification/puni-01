import { describe, expect, test } from 'bun:test';
import { prioritiesCommandBinding } from './priorities.command';
import { formatPriorityFilter, testPriorities } from './test-priorities';

describe('[p20] burokrat priorities', () => {
  test('lists p10, p20 and p30, highest first: a lower number is a higher priority', () => {
    const numbers = testPriorities.map(({ id }) => Number(id.slice(1)));
    expect(testPriorities.map(({ id }) => id)).toEqual(['p10', 'p20', 'p30']);
    expect(numbers).toEqual([...numbers].sort((left, right) => left - right));
  });

  test('a level runs through the bun test filter on its tag', () => {
    expect(formatPriorityFilter('p20')).toBe("bun test -t '\\[p20\\] '");
  });

  test('prints the tagging, each level with what it covers and how to run it, then the smoke tests, and exits 0', () => {
    let printed = '';
    const code = prioritiesCommandBinding.print(
      {
        marking: {
          tag: 'a title starts with its level',
          order: 'p10 before p20',
          unsure: 'take the higher number',
        },
        levels: [
          { id: 'p10', title: 'The core', covers: 'what breaks everything', examples: ['parsing'] },
        ],
        smoke: { run: 'bun run gate:smoke', runs: 'a few', when: 'on push', choose: 'fast' },
      },
      {
        cwd: '.',
        stdout: (text: string) => {
          printed += text;
        },
        stderr: () => undefined,
      },
      { kind: 'burokrat priorities' },
    );
    expect([code, printed]).toEqual([
      0,
      [
        'tag: a title starts with its level',
        'order: p10 before p20',
        'unsure: take the higher number',
        'p10: The core',
        '  what breaks everything',
        '  - parsing',
        "  run: bun test -t '\\[p10\\] '",
        'smoke: bun run gate:smoke',
        '  runs a few',
        '  on push',
        '  a file joins when fast',
        '',
      ].join('\n'),
    ]);
  });
});
