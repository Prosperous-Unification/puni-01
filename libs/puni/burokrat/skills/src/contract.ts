import type { Services } from '@puni-monorepo/shared-service';
import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { Commands } from '@puni-monorepo/shared-command';

/** The agent harnesses whose project skill directories this command can select. */
export const skillsPlatforms = ['codex', 'claude', 'gemini', 'copilot', 'cursor'] as const;

/** A request to install PUNI's project skills for one harness, or all when omitted. */
export interface SkillsInstallRequest {
  readonly kind: 'burokrat skills install';
  readonly platform?: (typeof skillsPlatforms)[number] | undefined;
}

/** Which skill files were created, or the reason an installation was refused. */
export type SkillsInstallOutcome =
  | { readonly kind: 'installed'; readonly created: readonly string[] }
  | { readonly kind: 'refused'; readonly reason: string };

/** The capability to install the bundled skills into the system-state checkout found from cwd. */
export type SkillsInstaller = (
  cwd: string,
  platform: SkillsInstallRequest['platform'],
) => SkillsInstallOutcome;

/** Access to the bundled skills and their destinations under a checkout root. */
export interface SkillFiles {
  /** Finds all conflicts before creating missing files and preserves existing files. */
  install(root: string, platform: SkillsInstallRequest['platform']): SkillsInstallOutcome;
}

/** What the skills module needs to locate the target checkout. */
export interface SkillsRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
}

/** A `skills install` call's input: the one harness to install for, or none for all. */
export type SkillsInstallInput = Omit<SkillsInstallRequest, 'kind'>;

/** What `skills install` created, when it was not refused: each new path, none when current. */
export type SkillsInstalled = Exclude<SkillsInstallOutcome, { readonly kind: 'refused' }>;

/** The leaves of the skills group, by command path. */
export interface SkillsLeaves {
  readonly 'burokrat skills install': {
    readonly request: SkillsInstallRequest;
    readonly input: SkillsInstallInput;
    readonly output: SkillsInstalled;
  };
}

/** The commands of the skills group, as the command line runs them. */
export type SkillsCommands = Commands<SkillsLeaves>;

/** What the skills module exports: the services of its leaves, by command path. */
export interface SkillsExports {
  readonly burokratSkillsServices: Services<SkillsLeaves>;
}
