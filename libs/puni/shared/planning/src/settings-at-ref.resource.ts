import { settingsExplanation } from './settings-report';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { PuniGit, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { PuniPlanningSettingsRefused, PuniPlanningSettingsUnreadable } from './failures';
import type { PuniPlanningSettingsResolver, PuniSettingsAtRefInput } from './contract';
import { defectCall, defectToolUnstarted, refuseCall } from '@puni-monorepo/shared-service';
interface PuniSettingsRequirements {
  checkoutRegistry: PuniRepositoryRegistryResource;
  processRunner: PuniProcessRunner;
  git: PuniGit;
  planningSettings: PuniPlanningSettingsResolver;
}

export function settingsAtRef({
  checkoutRegistry,
  processRunner,
  planningSettings,
  git,
}: PuniSettingsRequirements) {
  return (cwd: string, input: PuniSettingsAtRefInput) => {
    const { target, ref } = input;
    const workflow = target.startsWith('nav/settings/') ? target.split('/')[2] : target;
    if (workflow !== 'plan' && workflow !== 'build')
      return refuseCall(
        'Choose plan, build or a committed preset under nav/settings/plan or nav/settings/build.',
      );
    if (target !== workflow && input.preset !== undefined)
      return refuseCall('Choose one preset using the target path or --settings-preset.');
    const found = checkoutRegistry.locate(cwd);
    const { root } =
      found.type === 'system-records' ? found : checkoutRegistry.resolve(found, 'system-records');
    const revision = processRunner.run(
      ['git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
      { cwd: root },
    );
    if (revision.kind === 'unstarted') return defectToolUnstarted('git', revision.reason);
    if (revision.exitCode !== 0)
      return refuseCall('Cannot resolve records revision ' + ref + ': ' + revision.stderr.trim());
    const commit = revision.stdout.trim();
    try {
      return settingsExplanation(planningSettings, {
        ...input,
        workflow,
        root,
        commit,
        legacyPreset(source) {
          const file = git.readCommittedText(root, commit, source);
          if (!('text' in file)) return defectCall('Cannot read pinned legacy settings ' + source);
          return JSON.parse(file.text) as unknown;
        },
        settings: target === workflow ? input.preset : target,
      });
    } catch (caught) {
      if (caught instanceof PuniPlanningSettingsRefused) return refuseCall(caught.message, caught);
      if (caught instanceof PuniPlanningSettingsUnreadable)
        return defectCall(caught.message, caught);
      throw caught;
    }
  };
}
