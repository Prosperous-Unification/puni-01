import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniDashRunCommandBindings } from './contract';
import { runLog } from './run-log';

/** `log`: one run to record, with the options of `recordAddParser`. */
export const dashRunLogParser = recordAddParser(runLog);

/**
 * The `run log` command: its service files the run in `bur/assessments/` of the records repository,
 * and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const dashRunLogCommandBinding: PuniDashRunCommandBindings['dash run log'] =
  recordAddCommandBinding;
