import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { PuniPlanningSettingsRefused } from './failures';
import { settingsDirectory, type PuniPlanningSettingsOverlay } from './settings-definition';

const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const fileName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;

export function isSettingsFile(workflow: string, source: string): boolean {
  const directory = settingsDirectory(workflow);
  return source.startsWith(directory) && fileName.test(source.slice(directory.length));
}

export function isCommittedSettingsFile(
  workflow: string,
  source: string,
  commit: string | null,
): boolean {
  return commit !== null && fullHash.test(commit) && isSettingsFile(workflow, source);
}

export function refuseSettings(workflow: string, problem: string): never {
  throw new PuniPlanningSettingsRefused({ details: { workflow, problem } });
}

export function settingsObject(
  workflow: string,
  name: string,
  text: string,
): PuniPlanningSettingsOverlay {
  const parsed = parseJson(text);
  if ('problem' in parsed) return refuseSettings(workflow, `${name} ${parsed.problem}`);
  return isRecord(parsed.value)
    ? parsed.value
    : refuseSettings(workflow, `${name} is not a JSON object`);
}

export interface PuniSettingsLayer {
  readonly source: string;
  readonly commit: string | null;
  readonly digest: string;
  readonly presetText: string;
}
