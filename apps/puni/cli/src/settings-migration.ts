import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { gitRepositoryPointerEnvUnset } from '@puni-monorepo/shared-adapters';
import type { PuniRepositoryPairsRequirements } from '@puni-monorepo/shared-checkout';
import {
  createSettingsMigration,
  type PuniPlanningSettingsResolver,
} from '@puni-monorepo/shared-planning';
import { defectToolUnstarted, refuseCall } from '@puni-monorepo/shared-service';

/**
 * The CLI's `migrateSettings` service: the settings migration over a temporary candidate
 * directory, with Git run as a process outside any repository the caller's environment points at.
 */
export const migrateSettingsService = ({
  fileSystem,
  git,
  checkoutRegistry,
  planningSettings,
  processRunner,
}: PuniRepositoryPairsRequirements & {
  planningSettings: PuniPlanningSettingsResolver;
  processRunner: PuniProcessRunner;
}) =>
  createSettingsMigration({
    fileSystem,
    git,
    checkoutRegistry,
    planningSettings,
    createCandidateDirectory: () => mkdtempSync(join(tmpdir(), 'puni-settings-')),
    removeCandidate(directory) {
      rmSync(directory, { recursive: true, force: true });
    },
    runGitCommand(root, args, env) {
      const child = processRunner.run(['git', ...args], {
        cwd: root,
        env: { ...gitRepositoryPointerEnvUnset, ...env },
      });
      if (child.kind === 'unstarted') return defectToolUnstarted('git', child.reason);
      if (child.exitCode !== 0) return refuseCall('Git migration failed: ' + child.stderr.trim());
      return child.stdout.trim();
    },
  });
