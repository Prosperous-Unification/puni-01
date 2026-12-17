import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniSettingRow, PuniSettingsExplanation } from './settings-report';

function settingLine(row: PuniSettingRow) {
  const initial = row.default === null ? 'unset' : JSON.stringify(row.default);
  return `${row.path} = ${String(row.value)} (${row.unit}, default ${initial}, ${row.source}) ${row.effect} ${row.cost}`;
}

export function settingsExplanationText(report: PuniSettingsExplanation) {
  const { comparison, observations, ...selected } = report;
  function lines(label: string, value: unknown, indent = ''): string[] {
    if (Array.isArray(value))
      return [
        indent + label,
        ...value.flatMap((entry: unknown) => lines('•', entry, indent + '  ')),
      ];
    if (isRecord(value))
      return [
        indent + label,
        ...Object.entries(value).flatMap(([key, entry]) => lines(key, entry, indent + '  ')),
      ];
    return [indent + label + ' ' + (typeof value === 'string' ? value : JSON.stringify(value))];
  }
  const section = ({
    rows,
    ...summary
  }: Omit<PuniSettingsExplanation, 'comparison' | 'observations' | 'recordsRevision'>) =>
    [
      ...Object.entries(summary).flatMap(([label, value]) => lines(label, value)),
      'Settings',
      ...rows.map(settingLine),
    ].join('\n');
  return (
    [
      section(selected),
      ...(comparison ?? []).map(section),
      ...(observations ? lines('Observed', observations) : []),
    ].join('\n\n') + '\n'
  );
}
