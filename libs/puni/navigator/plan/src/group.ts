import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniPlanCommands } from './contract';
import { exportCommand, exportParser } from './export.command';
import { impactCommand, impactParser } from './impact.command';
import { planAddCommand, planAddParser } from './plan-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['plan'] };

/**
 * The `plan` sub-group, parsed after its name. A bare `plan` yields a request to print the
 * sub-group's help.
 */
export const planParser = map(
  optional(
    or(
      command('add', planAddParser, {
        brief: message`File a plan in the records repository.`,
      }),
      command('export', exportParser, {
        brief: message`Write a filed plan as a file the WBS platform imports.`,
      }),
      command('impact', impactParser, {
        brief: message`Show what changing one decision of a filed plan reaches.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the plan group, by command path. */
export const planCommands: PuniPlanCommands = {
  'navigator plan add': planAddCommand,
  'navigator plan export': exportCommand,
  'navigator plan impact': impactCommand,
};
