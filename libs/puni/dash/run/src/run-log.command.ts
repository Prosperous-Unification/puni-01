import { recordAddCommandBinding, createRecordAddParser } from '@puni-monorepo/shared-records';
import type { PuniDashRunCommandBindings } from './contract';
import { runLog } from './run-log';

export const dashRunLogParser = createRecordAddParser(runLog);

export const dashRunLogCommandBinding: PuniDashRunCommandBindings['dash run log'] =
  recordAddCommandBinding;
