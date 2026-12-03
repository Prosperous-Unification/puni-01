import { argument, choice, constant, message, object, string } from '@optique/core';
import { planStatuses } from '@puni-monorepo/shared-records';
import type { PlanCommands } from './contract';

/** `status PATH STATUS`: a plan to give another status. */
export const planStatusParser = object({
  kind: constant('navigator plan status'),
  plan: argument(string({ metavar: 'PATH' }), {
    description: message`The plan's path in the records repository; its status's directory may be left out.`,
  }),
  status: argument(choice(planStatuses, { metavar: 'STATUS' }), {
    description: message`The status the plan is to have.`,
  }),
});

/** The `plan status` command: its service moves the plan and commits nothing; this prints both paths. */
export const planStatusCommand: PlanCommands['navigator plan status'] = {
  input: ({ plan, status }) => ({ plan, status }),
  print({ from, path }, io) {
    io.stdout(`${from} -> ${path}\n`);
    return 0;
  },
};
