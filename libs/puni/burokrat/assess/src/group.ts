import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAssessCommandBindings } from './contract';
import { assessOutcomesCommandBinding, assessOutcomesParser } from './outcomes.command';
import { assessTemplatesCommandBinding, assessTemplatesParser } from './templates.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['assess'] };

/**
 * The `assess` group, parsed after its name. A bare `assess` yields a request to print the
 * group's help.
 */
export const assessParser = map(
  optional(
    or(
      command('outcomes', assessOutcomesParser, {
        brief: message`Say what the agent work of a period cost per accepted outcome.`,
      }),
      command('templates', assessTemplatesParser, {
        brief: message`List versioned assessment criteria maps.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the assess group, by command path. */
export const assessCommandBindings: PuniAssessCommandBindings = {
  'burokrat assess templates': assessTemplatesCommandBinding,
  'burokrat assess outcomes': assessOutcomesCommandBinding,
};
