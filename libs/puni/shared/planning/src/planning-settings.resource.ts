import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import { PuniPlanningSettingsUnreadable } from './failures';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import { type } from 'arktype';
import type {
  PuniPlanningSettingsResolver,
  PuniResolvedPlanningSettings,
  PuniPlanningSettingsRequest,
} from './contract';
import { mergedSettings } from './merge-settings';
import { judgeLegacyPointOverride, planSettingsSnapshot } from './plan-strictness';
import {
  settingsDirectory,
  handedAway,
  type PuniPlanningSettingsOverlay,
  type PuniAcceptanceSettings,
} from './settings-definition';
import {
  refuseSettings,
  isCommittedSettingsFile,
  isSettingsFile,
  type PuniSettingsLayer,
  settingsObject,
} from './settings-layer';
import { buildSettingsSnapshot, runtimeSettings } from './strictness-layers';

export function createPlanningSettings({ git }: { git: PuniGit }): PuniPlanningSettingsResolver {
  return {
    resolve<Values extends PuniAcceptanceSettings>(
      request: PuniPlanningSettingsRequest<Values>,
    ): PuniResolvedPlanningSettings<Values> {
      const { definition, set = '{}', strictness, size } = request;
      const { workflow, schema, defaults, quick, judgeSettings } = definition;
      const { presetText, ...layer } = settingsLayer(git, workflow, request, quick);
      const overlay = settingsObject(workflow, layer.source, presetText);
      const overrides = runtimeSettings(
        workflow,
        settingsObject(workflow, 'the input settings-override', set),
        strictness,
      );
      const refuse = (problem: string): never => refuseSettings(workflow, problem);
      if (workflow === 'plan' && ('schemaVersion' in overlay || 'strictness' in overrides)) {
        const snapshot = planSettingsSnapshot({ ...layer, presetText }, overlay, overrides, size);
        const values = schema(snapshot.values);
        if (values instanceof type.errors) return refuse(values.summary);
        return { ...layer, overrides, ...snapshot, values };
      }
      const handed = handedAway({
        acceptance: overrides['acceptance'] === 'waived' ? 'waived' : 'owner',
        autonomy:
          isRecord(overrides['autonomy']) && overrides['autonomy']['mode'] === 'delegate'
            ? { mode: 'delegate' }
            : undefined,
      });
      if (handed.length > 0) {
        refuse(
          `the input settings-override cannot ${handed.join(' or ')}; only a settings-preset file can`,
        );
      }
      const committed = schema(mergedSettings(defaults, overlay));
      if (committed instanceof type.errors) return refuse(committed.summary);
      const problems = judgeSettings(committed);
      if (problems.length > 0) refuse(problems.join('; '));
      const values = schema(mergedSettings(committed, overrides));
      if (values instanceof type.errors) return refuse(values.summary);
      const invalid = judgeSettings(values);
      if (invalid.length > 0) refuse(invalid.join('; '));
      const changed = Object.keys(overrides).join(', ');
      const handedByFile = handedAway(values);
      if (handedByFile.length > 0 && changed !== '') {
        refuse(
          `the input settings-override cannot change ${changed} when the settings ${handedByFile.join(' and ')}`,
        );
      }
      if (workflow === 'plan') judgeLegacyPointOverride(overlay, overrides);
      return { ...layer, overrides, values };
    },
    resolveBuild(request) {
      const { presetText, ...layer } = settingsLayer(git, 'build', request, {});
      const preset = settingsObject('build', layer.source, presetText);
      if (layer.commit !== null && preset['schemaVersion'] !== 2)
        return refuseSettings('build', 'set schemaVersion to 2 for a build preset');
      const overrides = runtimeSettings(
        'build',
        settingsObject('build', 'the input settings-override', request.set ?? '{}'),
        request.strictness,
      );
      return { ...layer, overrides, ...buildSettingsSnapshot(preset, overrides) };
    },
  };
}

function settingsLayer(
  git: PuniGit,
  workflow: string,
  {
    root,
    commit,
    settings = 'default',
  }: {
    root: string;
    commit: string;
    settings?: string | undefined;
  },
  quick: PuniPlanningSettingsOverlay,
): PuniSettingsLayer {
  const shipped = () => {
    const presetText = canonicalJson(settings === 'quick' ? quick : {});
    return { source: settings, commit: null, digest: sha256(presetText), presetText };
  };
  if (settings === 'quick' || (settings === 'default' && workflow !== 'plan')) return shipped();
  const directory = settingsDirectory(workflow);
  const source = settings === 'default' ? `${directory}default.json` : settings;
  if (!isSettingsFile(workflow, source))
    return refuseSettings(workflow, `${source} is not default, quick or ${directory}<name>.json`);
  if (!isCommittedSettingsFile(workflow, source, commit))
    return refuseSettings(workflow, `${commit} is not the full hash of a commit`);
  const file = git.readCommittedText(root, commit, source);
  if ('failure' in file)
    throw new PuniPlanningSettingsUnreadable({ details: { path: source, reason: file.failure } });
  if ('absent' in file)
    return settings === 'default'
      ? shipped()
      : refuseSettings(workflow, `the commit ${commit} has no file ${source}`);
  if ('irregular' in file)
    return refuseSettings(workflow, `${source} is not a regular file at ${commit}`);
  return { source, commit, digest: sha256(file.text), presetText: file.text };
}
