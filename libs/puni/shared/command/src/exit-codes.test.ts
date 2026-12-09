import { describe, expect, test } from 'bun:test';
import { formatMessage } from '@optique/core';
import { exitCodeOf, exitCodesHelp, puniExitCodes } from './exit-codes';

const codes = Object.values(puniExitCodes).map(({ code }) => code);

describe('[p10] [smoke] the exit codes', () => {
  test('are distinct, 0 to 3 for the generic outcomes, 10 up for the specific ones, none past 125', () => {
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((code) => code < 10)).toEqual([0, 1, 2, 3]);
    expect(codes.every((code) => code <= 125)).toBe(true);
  });

  test('a failure exits with the code its tag names, found along its causes', () => {
    const named = { _tag: 'test/Named' };
    const wrapped = { _tag: 'test/Wrapper', cause: { cause: named } };
    expect(exitCodeOf(wrapped, { 'test/Named': 'notARepository' })).toBe(10);
    expect(exitCodeOf(wrapped, { 'test/Wrapper': 'remoteFailed' })).toBe(13);
  });

  test('a recognized failure without a code of its own exits failed', () => {
    expect(exitCodeOf({ _tag: 'test/Other' }, { 'test/Named': 'notARepository' })).toBe(1);
    expect(exitCodeOf('a string', {})).toBe(1);
  });

  test('the help lists every code with its meaning', () => {
    const help = formatMessage(exitCodesHelp());
    for (const { code, means } of Object.values(puniExitCodes)) {
      expect(help).toContain(`${String(code)}  ${means}`);
    }
  });
});
