import { explainDefect } from '@puni-monorepo/shared-checkout';
import { type PuniServiceTable, serviceOf, unlessStopped } from '@puni-monorepo/shared-service';
import type {
  PuniRouteHooksResource,
  PuniSkillFilesResource,
  PuniSkillsInstaller,
  PuniRouteDirectives,
  PuniSkillsCommandSignatures,
  PuniSkillsRequirements,
} from './contract';

export function createSkillsInstaller({
  checkoutRegistry,
  skillFiles,
  routeHooks,
}: Pick<PuniSkillsRequirements, 'checkoutRegistry'> & {
  readonly skillFiles: PuniSkillFilesResource;
  readonly routeHooks: PuniRouteHooksResource;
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
      const planned = routeHooks.plan(repository.root, platform);
      if ('kind' in planned) return planned;
      const skills = skillFiles.install(repository.root, platform);
      if (skills.kind !== 'installed') return skills;
      const hooks = planned.apply();
      return {
        ...skills,
        created: [...skills.created, ...hooks.created],
        updated: [...skills.updated, ...hooks.updated],
      };
    } catch (caught) {
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return { kind: 'defective', reason, cause: caught };
    }
  };
}

export function createSkillsServices({
  skillsInstaller,
  routeDirectives,
}: {
  readonly skillsInstaller: PuniSkillsInstaller;
  readonly routeDirectives: PuniRouteDirectives;
}): PuniServiceTable<PuniSkillsCommandSignatures> {
  return {
    'burokrat skills route': serviceOf('burokrat skills route', (root) => routeDirectives(root)),
    'burokrat skills install': serviceOf('burokrat skills install', (root, input) => {
      return unlessStopped(skillsInstaller(root, input.platform));
    }),
  };
}
