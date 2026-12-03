import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import { advanceCommand, advanceParser } from './advance.command';
import type { PlanCommands } from './contract';
import { exportCommand, exportParser } from './export.command';
import { planAddCommand, planAddParser } from './plan-add.command';
import { planStatusCommand, planStatusParser } from './plan-status.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['plan'] };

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
      command('status', planStatusParser, {
        brief: message`Give a plan another status and move it to that status's directory.`,
      }),
      command('advance', advanceParser, {
        brief: message`Take one reply of a plan and say where it leads.`,
      }),
      command('export', exportParser, {
        brief: message`Write a filed plan as a file the WBS platform imports.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the plan group, by command path. */
export const planCommands: PlanCommands = {
  'navigator plan add': planAddCommand,
  'navigator plan status': planStatusCommand,
  'navigator plan advance': advanceCommand,
  'navigator plan export': exportCommand,
};
