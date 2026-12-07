import { defineException } from 'application-exception';

/** Settings a planning run cannot use, naming what is wrong with them: a refused input. */
export const PuniPlanningSettingsRefused = defineException({
  tag: 'puni/shared-planning/SettingsRefused',
  message: ({ workflow, problem }: { readonly workflow: string; readonly problem: string }) =>
    `the settings of ${workflow} are refused: ${problem}`,
});

/** A settings file git could not read, for another reason than that the commit lacks it. */
export const PuniPlanningSettingsUnreadable = defineException({
  tag: 'puni/shared-planning/SettingsUnreadable',
  message: ({ path, reason }: { readonly path: string; readonly reason: string }) =>
    `cannot read the settings file ${path}: ${reason}`,
});
