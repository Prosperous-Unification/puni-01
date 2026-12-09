import { describe, expect, test } from 'bun:test';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import { failureExitCodes } from './main';

describe('[p10] [smoke] the failure exit codes', () => {
  test('every specific code is the code of a failure, so none is unreachable', () => {
    const given = new Set<string>(Object.values(failureExitCodes));
    const specific = Object.entries(puniExitCodes)
      .filter(([, { code }]) => code >= 10)
      .map(([name]) => name);
    expect(specific.filter((name) => !given.has(name))).toEqual([]);
  });

  test('no failure takes a generic code: those are the outcomes themselves', () => {
    expect(Object.values(failureExitCodes).filter((name) => puniExitCodes[name].code < 10)).toEqual(
      [],
    );
  });
});
