import { choice, merge, message, object, option, optional } from '@optique/core';
import { planStatuses, recordAddCommand, recordAddParser } from '@puni-monorepo/shared-records';
import type { PlanCommands } from './contract';
import { planAdd } from './plan-add';

/** One plan to file, with the options of `recordAddParser`, and its status. */
export const planAddParser = merge(
  recordAddParser(planAdd),
  object({
    status: optional(
      option('--status', choice(planStatuses, { metavar: 'STATUS' }), {
        description: message`The plan's status and its directory (default: draft).`,
      }),
    ),
  }),
);

/**
 * The `plan add` command: its service files the plan in the directory of its status in the records
 * repository, and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const planAddCommand: PlanCommands['navigator plan add'] = {
  ...recordAddCommand,
  input: (request) => ({ ...recordAddCommand.input(request), status: request.status }),
};
