import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { dashProgressParser } from './group';

describe('[p20] dashProgressParser', () => {
  test('a bare progress asks for its help', () => {
    expect(parse(dashProgressParser, [])).toEqual({
      success: true,
      value: { kind: 'help', path: ['progress'] },
    });
  });

  test.each(['stray', '--bogus'])('%s is refused', (line) => {
    expect(parse(dashProgressParser, [line]).success).toBe(false);
  });
});
