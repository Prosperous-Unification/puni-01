import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import { type as arktype } from 'arktype';
import type { PuniPlanningSettings, PuniResolvedSettings, PuniSettingsRequest } from './contract';
import { PuniSettingsRefused, PuniSettingsUnreadable } from './failures';
import { mergeSettings } from './merge-settings';
import {
  handedAway,
  settingsDirectory,
  type PuniSettingsOverlay,
  type PuniWithAcceptance,
} from './settings-definition';

const fullHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const fileName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;

/** What lies between a run's defaults and its `set`, and where it came from. */
interface Layer extends Pick<
  PuniResolvedSettings<PuniWithAcceptance>,
  'source' | 'commit' | 'digest'
> {
  readonly overlay: PuniSettingsOverlay;
}

/** Resolves settings, reading a settings file through {@link PuniGit}. */
export function createPlanningSettings({ git }: { git: PuniGit }): PuniPlanningSettings {
  return {
    resolve<Values extends PuniWithAcceptance>({
      definition,
      root,
      commit,
      settings = 'default',
      set = '{}',
    }: PuniSettingsRequest<Values>): PuniResolvedSettings<Values> {
      const { workflow, schema, defaults, quick, judgeSettings } = definition;
      const refuse = (problem: string): never => {
        throw new PuniSettingsRefused({ details: { workflow, problem } });
      };
      const readObject = (name: string, text: string): PuniSettingsOverlay => {
        const parsed = parseJson(text);
        if ('problem' in parsed) return refuse(`${name} ${parsed.problem}`);
        return isRecord(parsed.value) ? parsed.value : refuse(`${name} is not a JSON object`);
      };
      const readLayer = (): Layer => {
        if (settings === 'default' || settings === 'quick') {
          const overlay = settings === 'quick' ? quick : {};
          const digest = sha256(canonicalJson(overlay));
          return { source: settings, commit: null, digest, overlay };
        }
        const directory = settingsDirectory(workflow);
        if (!settings.startsWith(directory) || !fileName.test(settings.slice(directory.length))) {
          return refuse(`${settings} is not default, quick or ${directory}<name>.json`);
        }
        if (!fullHash.test(commit)) return refuse(`${commit} is not the full hash of a commit`);
        const file = git.readCommittedText(root, commit, settings);
        if ('failure' in file) {
          throw new PuniSettingsUnreadable({ details: { path: settings, reason: file.failure } });
        }
        if ('absent' in file) return refuse(`the commit ${commit} has no file ${settings}`);
        if ('irregular' in file) return refuse(`${settings} is not a regular file at ${commit}`);
        const overlay = readObject(settings, file.text);
        return { source: settings, commit, digest: sha256(file.text), overlay };
      };

      const { overlay, ...layer } = readLayer();
      const overrides = readObject('the input set', set);
      const handed = handedAway({
        acceptance: overrides['acceptance'] === 'waived' ? 'waived' : 'owner',
        autonomy:
          isRecord(overrides['autonomy']) && overrides['autonomy']['mode'] === 'delegate'
            ? { mode: 'delegate' }
            : undefined,
      });
      if (handed.length > 0) {
        refuse(`the input set cannot ${handed.join(' or ')}; only a committed settings file can`);
      }
      const values = schema(mergeSettings(mergeSettings(defaults, overlay), overrides));
      if (values instanceof arktype.errors) return refuse(values.summary);
      const problems = judgeSettings(values);
      if (problems.length > 0) refuse(problems.join('; '));
      const changed = Object.keys(overrides).join(', ');
      const handedByFile = handedAway(values);
      if (handedByFile.length > 0 && changed !== '') {
        refuse(
          `the input set cannot change ${changed} when the settings ${handedByFile.join(' and ')}`,
        );
      }
      return { ...layer, overrides, values };
    },
  };
}
