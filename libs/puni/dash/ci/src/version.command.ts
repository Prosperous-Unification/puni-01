import { constant, object } from '@optique/core';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniDashCiCommandBindings } from './contract';

export const ciVersionParser = object({ kind: constant('dash ci version') });

export const ciVersionCommandBinding: PuniDashCiCommandBindings['dash ci version'] = {
  input: () => ({}),
  print({ version }, io) {
    io.stdout(`${version}\n`);
    return puniExitCodes.done.code;
  },
};
