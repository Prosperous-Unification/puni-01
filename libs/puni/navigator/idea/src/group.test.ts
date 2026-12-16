import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { ideaParser } from './group';

describe('[p20] ideaParser', () => {
  test('a bare idea asks for its help', () => {
    expect(parse(ideaParser, [])).toEqual({
      success: true,
      value: { kind: 'help', path: ['idea'] },
    });
  });

  test.each(['stray', '--bogus'])('%s is refused', (line) => {
    expect(parse(ideaParser, [line]).success).toBe(false);
  });
});

// Hosted qualification range fixture.
