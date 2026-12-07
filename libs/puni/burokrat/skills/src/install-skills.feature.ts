import { explainDefect } from '@puni-monorepo/shared-checkout';
import { defectCall, type PuniServiceTable, serviceOf } from '@puni-monorepo/shared-service';
import type {
  PuniSkillFilesResource,
  PuniSkillsInstaller,
  PuniSkillsCommandSignatures,
  PuniSkillsRequirements,
} from './contract';

/** Installs the bundled skills in the current system-state repository, reporting checkout defects. */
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

/**
 * The services of the skills group: `burokrat skills install` installs into the call's workspace
 * and answers what it created; a refused installation is thrown as `PuniServiceCallDefective`, as the
 * command has always failed it with exit 1.
 */
export function createSkillsServices({
  skillsInstaller,
}: {
  readonly skillsInstaller: PuniSkillsInstaller;
}): PuniServiceTable<PuniSkillsCommandSignatures> {
  return {
    'burokrat skills install': serviceOf('burokrat skills install', (root, input) => {
      const outcome = skillsInstaller(root, input.platform);
      if (outcome.kind === 'refused') return defectCall(outcome.reason);
      return outcome;
    }),
  };
}
