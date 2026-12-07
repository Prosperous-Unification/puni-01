import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAssessCommandBindings } from './contract';
import { assessOutcomesCommandBinding, assessOutcomesParser } from './outcomes.command';
import { assessTemplatesCommandBinding, assessTemplatesParser } from './templates.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['assess'] };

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

export const assessCommandBindings: PuniAssessCommandBindings = {
  'burokrat assess templates': assessTemplatesCommandBinding,
  'burokrat assess outcomes': assessOutcomesCommandBinding,
};
