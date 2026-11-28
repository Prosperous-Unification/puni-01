import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { RunCommands } from './contract';
import { runLogCommand, runLogParser } from './run-log.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['run'] };

/**
 * The `run` group, parsed after its name. A bare `run` yields a request to print the group's
 * help.
 */
export const runParser = map(
  optional(
    command('log', runLogParser, {
      brief: message`Record a run's outcome as an assessment in the records repository.`,
    }),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the run group, by command path. */
export const runCommands: RunCommands = {
  'dash run log': runLogCommand,
};
