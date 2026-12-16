import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { navigatorProgressParser } from './group';

describe('[p20] navigatorProgressParser', () => {
  test('a bare progress asks for its help', () => {
    expect(parse(navigatorProgressParser, [])).toEqual({
      success: true,
      value: { kind: 'help', path: ['progress'] },
    });
  });

  test.each(['stray', '--bogus'])('%s is refused', (line) => {
    expect(parse(navigatorProgressParser, [line]).success).toBe(false);
  });
});

// Hosted qualification range fixture.
