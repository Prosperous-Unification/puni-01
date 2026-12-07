import {
  argument,
  choice,
  constant,
  float,
  message,
  object,
  option,
  string,
  withDefault,
} from '@optique/core';
import type { PuniPlanCommandBindings } from './contract';
import { projectDefaults } from './wbs-plan-defaults';

/** `export --format wbs-plan [--budget-factor N] [--timezone ZONE] PATH`: a filed plan as a file to import. */
export const planExportParser = object({
  kind: constant('navigator plan export'),
  format: option('--format', choice(['wbs-plan'] as const, { metavar: 'FORMAT' }), {
    description: message`What to write: the import file of the WBS platform.`,
  }),
  budgetFactor: withDefault(
    option('--budget-factor', float({ metavar: 'N' }), {
      description: message`The budget factor of the project it goes to, which refuses another.`,
    }),
    projectDefaults.budgetFactor,
  ),
  timezone: withDefault(
    option('--timezone', string({ metavar: 'ZONE' }), {
      description: message`The IANA time zone of the project it goes to.`,
    }),
    projectDefaults.timezone,
  ),
  path: argument(string({ metavar: 'PATH' }), {
    description: message`The plan, by its path in the records repository.`,
  }),
});

/**
 * Prints the file as JSON, and to stderr the step codes, each of which the project it goes to must
 * have or be given.
 */
export const planExportCommandBinding: PuniPlanCommandBindings['navigator plan export'] = {
  input: ({ path, format, budgetFactor, timezone }) => ({ path, format, budgetFactor, timezone }),
  print: (file, io) => {
    io.stdout(`${JSON.stringify(file, null, 2)}\n`);
    io.stderr(`step codes: ${file.steps.map(({ code }) => code).join(', ')}\n`);
    return 0;
  },
};
