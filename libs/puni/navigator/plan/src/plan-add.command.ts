import type { Command } from '@puni-monorepo/shared-command';
import {
  createRecordAddCommand,
  type RecordAddService,
  recordAddParser,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { planAdd } from './plan-add';
import type { PlanAddRequest } from './contract';

/** One plan to file, with the options of `recordAddParser`. */
export const planAddParser = recordAddParser(planAdd);

/**
 * The `plan add` command: files the plan in `nav/plans/` of the records repository as
 * `createRecordAddCommand` of `@puni-monorepo/shared-records` says, every outcome and exit code included.
 */
export function createPlanAddCommand({
  navigatorPlanAddService,
  serviceEnv,
}: {
  readonly navigatorPlanAddService: RecordAddService;
  readonly serviceEnv: Env;
}): Command<PlanAddRequest> {
  return createRecordAddCommand(navigatorPlanAddService, serviceEnv);
}
