import type { PuniLeafServices } from '@puni-monorepo/shared-service';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { PuniLeafCommands } from '@puni-monorepo/shared-command';

/** The agent harnesses whose project skill directories this command can select. */
export const skillsPlatforms = ['codex', 'claude', 'gemini', 'copilot', 'cursor'] as const;

/** A request to install PUNI's project skills for one harness, or all when omitted. */
export interface PuniSkillsInstallRequest {
  readonly kind: 'burokrat skills install';
  readonly platform?: (typeof skillsPlatforms)[number] | undefined;
}

/** Which skill files were created, or the reason an installation was refused. */
export type PuniSkillsInstallOutcome =
  | { readonly kind: 'installed'; readonly created: readonly string[] }
  | { readonly kind: 'refused'; readonly reason: string };

/** The capability to install the bundled skills into the system-state checkout found from cwd. */
export type PuniSkillsInstaller = (
  cwd: string,
  platform: PuniSkillsInstallRequest['platform'],
) => PuniSkillsInstallOutcome;

/** Access to the bundled skills and their destinations under a checkout root. */
export interface PuniSkillFiles {
  /** Finds all conflicts before creating missing files and preserves existing files. */
  install(root: string, platform: PuniSkillsInstallRequest['platform']): PuniSkillsInstallOutcome;
}

/** What the skills module needs to locate the target checkout. */
export interface PuniSkillsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

/** A `skills install` call's input: the one harness to install for, or none for all. */
export type PuniSkillsInstallInput = Omit<PuniSkillsInstallRequest, 'kind'>;

/** What `skills install` created, when it was not refused: each new path, none when current. */
export type PuniSkillsInstalled = Exclude<PuniSkillsInstallOutcome, { readonly kind: 'refused' }>;

/** The leaves of the skills group, by command path. */
export interface PuniSkillsLeaves {
  readonly 'burokrat skills install': {
    readonly request: PuniSkillsInstallRequest;
    readonly input: PuniSkillsInstallInput;
    readonly output: PuniSkillsInstalled;
  };
}

/** The commands of the skills group, as the command line runs them. */
export type PuniSkillsCommands = PuniLeafCommands<PuniSkillsLeaves>;

/** What the skills module exports: the services of its leaves, by command path. */
export interface PuniSkillsExports {
  readonly burokratSkillsServices: PuniLeafServices<PuniSkillsLeaves>;
}
