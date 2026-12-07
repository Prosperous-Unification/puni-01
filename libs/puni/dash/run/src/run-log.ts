import type { PuniRecordAddCommand } from '@puni-monorepo/shared-records';

/**
 * `run log`: an `assessment` record, because a run's outcome is a measured result; its body by
 * default empty Command, Outcome and Evidence sections.
 */
export const runLog: PuniRecordAddCommand<'dash run log'> = {
  request: 'dash run log',
  kind: 'assessment',
  sections: ['Command', 'Outcome', 'Evidence'],
  noun: 'run',
  summarises: 'What the run measured',
};
