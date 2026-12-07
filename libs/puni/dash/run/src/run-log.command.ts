import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniDashRunCommandBindings } from './contract';
import { runLog } from './run-log';

export const dashRunLogParser = recordAddParser(runLog);

export const dashRunLogCommandBinding: PuniDashRunCommandBindings['dash run log'] =
  recordAddCommandBinding;
