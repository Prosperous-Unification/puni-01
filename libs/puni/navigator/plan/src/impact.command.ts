import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, option, optional, string } from '@optique/core';
import type { PuniDecisionReach } from '@puni-monorepo/shared-plan';
import type { PuniPlanCommandBindings } from './contract';

export const planImpactParser = object({
  kind: constant('navigator plan impact'),
  point: option('--point', string({ metavar: 'ID' }), {
    description: message`The point whose decision would change, such as f-3.`,
  }),
  option: optional(
    option('--option', string({ metavar: 'ID' }), {
      description: message`The option it would take; left out, its decision is withdrawn.`,
    }),
  ),
  json: option('--json', { description: message`Print the answer as JSON.` }),
  path: argument(string({ metavar: 'PATH' }), {
    description: message`The plan, by its path in the records repository.`,
  }),
});

function impactLines({ point, option, points, design, leaves, days }: PuniDecisionReach) {
  const change = option === undefined ? `withdrawing ${point}` : `${point} taking ${option}`;
  const listed = (items: readonly string[]) => (items.length === 0 ? 'none' : items.join(', '));
  const by = (effect: 'reopen' | 'review') =>
    points
      .filter((reached) => reached.effect === effect)
      .map(({ id, kind, from }) => `${id} (${kind} ${from})`);
  return [
    `What ${change} reaches:`,
    `  points reopened: ${listed(by('reopen'))}`,
    `  points to review: ${listed(by('review'))}`,
    `  design resting on them: ${listed(design)}`,
    `  leaves: ${listed(leaves)}`,
    `  days of work: ${String(Math.round(days * 100) / 100)}`,
  ];
}

export const planImpactCommandBinding: PuniPlanCommandBindings['navigator plan impact'] = {
  input: ({ path, point, option }) => ({
    path,
    point,
    ...(option === undefined ? {} : { option }),
  }),
  print: (reach, io, { json }) => {
    io.stdout(json ? `${JSON.stringify(reach, null, 2)}\n` : `${impactLines(reach).join('\n')}\n`);
    return puniExitCodes.done.code;
  },
};
