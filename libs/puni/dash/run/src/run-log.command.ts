import type { Command } from '@puni-monorepo/shared-command';
import {
  createRecordAddCommand,
  type RecordAddService,
  recordAddParser,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { runLog } from './run-log';
import type { RunLogRequest } from './contract';

/** `log`: one run to record, with the options of `recordAddParser`. */
export const runLogParser = recordAddParser(runLog);

/**
 * The `run log` command: files the run in `bur/assessments/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export function createRunLogCommand({
  dashRunLogService,
  serviceEnv,
}: {
  readonly dashRunLogService: RecordAddService;
  readonly serviceEnv: Env;
}): Command<RunLogRequest> {
  return createRecordAddCommand(dashRunLogService, serviceEnv);
}
