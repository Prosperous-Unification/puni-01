import { explainDefect } from '@puni-monorepo/shared-checkout';
import { type PuniServiceTable, serviceOf, unlessStopped } from '@puni-monorepo/shared-service';
import type {
  PuniSkillFilesResource,
  PuniSkillsInstaller,
  PuniSkillsCommandSignatures,
  PuniSkillsRequirements,
} from './contract';

export function createSkillsInstaller({
  checkoutRegistry,
  skillFiles,
}: Pick<PuniSkillsRequirements, 'checkoutRegistry'> & {
  readonly skillFiles: PuniSkillFilesResource;
}): PuniSkillsInstaller {
  return (cwd, platform) => {
    try {
      const repository = checkoutRegistry.locate(cwd);
      if (repository.type !== 'system-state') {
        return {
          kind: 'defective',
          reason: `skills install needs the system-state repository; ${repository.root}/puni.json declares this-repo-type ${repository.type}`,
        };
      }
      return skillFiles.install(repository.root, platform);
    } catch (caught) {
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return { kind: 'defective', reason, cause: caught };
    }
  };
}

export function createSkillsServices({
  skillsInstaller,
}: {
  readonly skillsInstaller: PuniSkillsInstaller;
}): PuniServiceTable<PuniSkillsCommandSignatures> {
  return {
    'burokrat skills install': serviceOf('burokrat skills install', (root, input) => {
      return unlessStopped(skillsInstaller(root, input.platform));
    }),
  };
}
