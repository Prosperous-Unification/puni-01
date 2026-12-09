import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, object } from '@optique/core';
import type { PuniRecordCommandBindings } from './contract';

export const recordVersionsParser = object({ kind: constant('burokrat record versions') });

export const recordVersionsCommandBinding: PuniRecordCommandBindings['burokrat record versions'] = {
  input: () => ({}),
  print(versions, io) {
    io.stdout(`${JSON.stringify(versions)}\n`);
    return puniExitCodes.done.code;
  },
};
