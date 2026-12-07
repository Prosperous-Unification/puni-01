import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniPlanCommandBindings } from './contract';
import { planExportCommandBinding, planExportParser } from './export.command';
import { planImpactCommandBinding, planImpactParser } from './impact.command';
import { planAddCommandBinding, planAddParser } from './plan-add.command';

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
      command('export', planExportParser, {
        brief: message`Write a filed plan as a file the WBS platform imports.`,
      }),
      command('impact', planImpactParser, {
        brief: message`Show what changing one decision of a filed plan reaches.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the plan group, by command path. */
export const planCommandBindings: PuniPlanCommandBindings = {
  'navigator plan add': planAddCommandBinding,
  'navigator plan export': planExportCommandBinding,
  'navigator plan impact': planImpactCommandBinding,
};
