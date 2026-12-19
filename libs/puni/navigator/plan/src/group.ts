import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniPlanCommandBindings } from './contract';
import { planExportCommandBinding, planExportParser } from './export.command';
import { planImpactCommandBinding, planImpactParser } from './impact.command';
import { planAddCommandBinding, planAddParser } from './plan-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['plan'] };

export const planParser = map(
  optional(
    or(
      describedCommand('add', planAddParser, {
        brief: message`File a plan in the records repository.`,
        description: message`Writes the plan as a Markdown file under nav/plans/<status>/ of the records checkout, named by the date and its title, and prints its path. The body comes from --body-file, or is only a heading of the title. Use it to file a plan written by hand; the plan workflow files its own.`,
        examples: [
          {
            line: 'puni navigator plan add --title "Example rollout" --topics ops,k3s --summary "Roll the example service out to the test nodes." --body-file plan.md',
            says: 'Files plan.md as a draft plan and prints its path.',
          },
          {
            line: 'puni navigator plan add --title "Example rollout, second try" --topics ops --summary "Roll it out in two steps." --supersedes nav/plans/020-confirmed/2026-01-01-example-rollout.md',
            says: 'Files a plan that replaces an earlier one, which gains superseded-by.',
          },
        ],
      }),
      describedCommand('export', planExportParser, {
        brief: message`Write a filed plan as a file the WBS platform imports.`,
        description: message`Reads a filed plan from the records repository and prints it as JSON in the import format of the WBS platform, with the step codes on stderr. The budget factor and time zone must match the project it is imported into. It writes no file.`,
        examples: [
          {
            line: 'puni navigator plan export --format wbs-plan nav/plans/020-confirmed/2026-01-01-example.md',
            says: 'Prints the import file of a confirmed plan, for a project of factor 1 in UTC.',
          },
          {
            line: 'puni navigator plan export --format wbs-plan --budget-factor 1.5 --timezone Europe/Berlin nav/plans/020-confirmed/2026-01-01-example.md',
            says: 'Exports it for a project with another budget factor and time zone.',
          },
        ],
      }),
      describedCommand('impact', planImpactParser, {
        brief: message`Show what changing one decision of a filed plan reaches.`,
        description: message`Reads a filed plan of form 2 and says what one point taking another option, or losing its decision, would reach: the points it reopens or puts to review, the design resting on them, the leaves and the days of work. It changes nothing; use it before reopening a decision.`,
        examples: [
          {
            line: 'puni navigator plan impact --point f-3 --option b nav/plans/020-confirmed/2026-01-01-example.md',
            says: 'Shows what f-3 taking option b would reach.',
          },
          {
            line: 'puni navigator plan impact --point f-3 --json nav/plans/020-confirmed/2026-01-01-example.md',
            says: 'Shows, as JSON, what withdrawing the decision of f-3 would reach.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const planCommandBindings: PuniPlanCommandBindings = {
  'navigator plan add': planAddCommandBinding,
  'navigator plan export': planExportCommandBinding,
  'navigator plan impact': planImpactCommandBinding,
};
