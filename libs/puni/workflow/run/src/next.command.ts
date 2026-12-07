import { constant, flag, message, object, option, string, withDefault } from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniWorkflowGroupCommandBindings } from './contract';
import { printAnswer } from './output.command';
import { profileOptions, readProfileChoice } from './profile-options';

/**
 * `next --state FILE [--profile NAME [--profile-for HINT=NAME]... | --no-profile]`: continue a
 * run, running every task it can, performing its agent tasks from now on with the profiles given,
 * or handing them out with `--no-profile`.
 */
export const workflowNextParser = object({
  kind: constant('workflow next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Continue the run whose state file is at this path.`,
  }),
  ...profileOptions,
  noProfile: withDefault(
    flag('--no-profile', {
      description: message`Hand the run's agent tasks out from now on, performing none.`,
    }),
    false,
  ),
});

/** Continues the run and prints where it stands as JSON, as {@link printAnswer} says. */
export const workflowNextCommandBinding: PuniWorkflowGroupCommandBindings['workflow next'] = {
  input: ({ state, noProfile, ...chosen }) => {
    const profileChoice = readProfileChoice(chosen);
    if (noProfile === true && profileChoice !== undefined) {
      return refuseCall('--no-profile is given without --profile');
    }
    if (noProfile === true) return { state, profileChoice: null };
    return { state, ...(profileChoice === undefined ? {} : { profileChoice }) };
  },
  print: printAnswer,
};
