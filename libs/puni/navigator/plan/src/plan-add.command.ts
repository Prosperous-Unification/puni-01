import { recordAddCommand, recordAddParser } from '@puni-monorepo/shared-records';
import type { PlanCommands } from './contract';
import { planAdd } from './plan-add';

/** One plan to file, with the options of `recordAddParser`. */
export const planAddParser = recordAddParser(planAdd);

/**
 * The `plan add` command: its service files the plan in `nav/plans/` of the records repository,
 * and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const planAddCommand: PlanCommands['navigator plan add'] = recordAddCommand;
