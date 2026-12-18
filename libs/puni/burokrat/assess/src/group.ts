import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAssessCommandBindings } from './contract';
import { assessOutcomesCommandBinding, assessOutcomesParser } from './outcomes.command';
import { assessTemplatesCommandBinding, assessTemplatesParser } from './templates.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['assess'] };

export const assessParser = map(
  optional(
    or(
      describedCommand('outcomes', assessOutcomesParser, {
        brief: message`Say what the agent work of a period cost per accepted outcome.`,
        description: message`Counts each first-parent merge into main within the period as an accepted outcome, prices the Claude Code and Codex usage logs of that period with a rate card, and prints the cost, the cost per outcome, how much of it is linked to a run, and the deliveries. Logs come from the default directories unless others are given.`,
        examples: [
          {
            line: 'puni burokrat assess outcomes --since 2026-01-01T00:00:00Z --until 2026-01-08T00:00:00Z',
            says: 'Prices the first week of January 2026 per merged outcome.',
          },
          {
            line: 'puni burokrat assess outcomes --since 2026-01-01T00:00:00Z --until 2026-02-01T00:00:00Z --json',
            says: 'Prints the whole breakdown of January 2026 as JSON.',
          },
        ],
      }),
      describedCommand('templates', assessTemplatesParser, {
        brief: message`List versioned assessment criteria maps.`,
        description: message`Prints each criteria map a review can use, as id@version: the shipped ones and those a team has filed under puni-assessments/. Use one as the template of a review.`,
        examples: [
          {
            line: 'puni burokrat assess templates',
            says: 'Lists the templates, such as code-quality@3.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const assessCommandBindings: PuniAssessCommandBindings = {
  'burokrat assess templates': assessTemplatesCommandBinding,
  'burokrat assess outcomes': assessOutcomesCommandBinding,
};
