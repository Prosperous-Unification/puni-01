import { describe, expect, test } from 'bun:test';
import { isSymbolName } from './docs';

describe('[p30] isSymbolName', () => {
  test.each(['renderIndex', 'CommandExitCode', 'PUNI_FAILURE_REPORT', 'x2Y'])(
    '%s reads as a symbol',
    (word) => {
      expect(isSymbolName(word)).toBe(true);
    },
  );

  test.each(['index', 'Index', 'README', 'CLAUDECODE', 'nx', 'Parser', 'scope', 'Burokrat'])(
    '%s reads as prose',
    (word) => {
      expect(isSymbolName(word)).toBe(false);
    },
  );
});
