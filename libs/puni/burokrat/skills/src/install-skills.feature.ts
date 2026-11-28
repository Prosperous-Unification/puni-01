import { explainDefect } from '@puni-monorepo/shared-checkout';
import { type Service, serviceOf } from '@puni-monorepo/shared-service';
import type {
  SkillFiles,
  SkillsInstaller,
  SkillsInstallInput,
  SkillsInstallOutcome,
  SkillsRequirements,
} from './contract';

/** Installs the bundled skills in the current system-state repository, reporting checkout defects. */
export function createSkillsInstaller({
  checkoutRegistry,
  skillFiles,
}: Pick<SkillsRequirements, 'checkoutRegistry'> & {
  readonly skillFiles: SkillFiles;
}): SkillsInstaller {
  return (cwd, platform) => {
    try {
      const repository = checkoutRegistry.locate(cwd);
      if (repository.type !== 'system-state') {
        return {
          kind: 'refused',
          reason: `skills install needs the system-state repository; ${repository.root}/puni.json declares this-repo-type ${repository.type}`,
        };
      }
      return skillFiles.install(repository.root, platform);
    } catch (caught) {
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return { kind: 'refused', reason };
    }
  };
}

/** The service `burokrat skills install` runs: it installs into the call's workspace. */
export function createSkillsInstallService({
  skillsInstaller,
}: {
  readonly skillsInstaller: SkillsInstaller;
}): Service<SkillsInstallInput, SkillsInstallOutcome> {
  return serviceOf('burokrat skills install', (root, input: SkillsInstallInput) =>
    skillsInstaller(root, input.platform),
  );
}
