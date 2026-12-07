import { defineException } from 'application-exception';

export const PuniPlanningSettingsRefused = defineException({
  tag: 'puni/shared-planning/SettingsRefused',
  message: ({ workflow, problem }: { readonly workflow: string; readonly problem: string }) =>
    `the settings of ${workflow} are refused: ${problem}`,
});

export const PuniPlanningSettingsUnreadable = defineException({
  tag: 'puni/shared-planning/SettingsUnreadable',
  message: ({ path, reason }: { readonly path: string; readonly reason: string }) =>
    `cannot read the settings file ${path}: ${reason}`,
});
