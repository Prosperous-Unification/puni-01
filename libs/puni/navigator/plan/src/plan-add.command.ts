import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniPlanCommandBindings } from './contract';
import { planAdd } from './plan-add';

/** One plan to file, with the options of `recordAddParser`. */
export const planAddParser = recordAddParser(planAdd);

/**
 * The `plan add` command: its service files the plan in the directory of its status in the records
 * repository, and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const planAddCommandBinding: PuniPlanCommandBindings['navigator plan add'] =
  recordAddCommandBinding;
