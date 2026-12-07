import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';

/** The agent harnesses whose project skill directories this command can select. */
export const skillsPlatforms = ['codex', 'claude', 'gemini', 'copilot', 'cursor'] as const;

/** A request to install PUNI's project skills for one harness, or all when omitted. */
export interface PuniSkillsInstallRequest {
  readonly kind: 'burokrat skills install';
  readonly platform?: (typeof skillsPlatforms)[number] | undefined;
}

/** What `skills install` created: each new path, none when current. */
export interface PuniSkillsInstalled {
  readonly kind: 'installed';
  readonly created: readonly string[];
}

/**
 * Which skill files were created, or why an installation could not be made: a checkout that is not
 * the system-state repository or cannot be read, or a skill file that conflicts, as `defective`.
 */
export type PuniSkillsInstallOutcome = PuniSkillsInstalled | PuniCallStop;

/** The capability to install the bundled skills into the system-state checkout found from cwd. */
export type PuniSkillsInstaller = (
  cwd: string,
  platform: PuniSkillsInstallRequest['platform'],
) => PuniSkillsInstallOutcome;

/** Access to the bundled skills and their destinations under a checkout root. */
export interface PuniSkillFilesResource {
  /** Finds all conflicts before creating missing files and preserves existing files. */
  install(root: string, platform: PuniSkillsInstallRequest['platform']): PuniSkillsInstallOutcome;
}

/** What the skills module needs to locate the target checkout. */
export interface PuniSkillsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

/** A `skills install` call's input: the one harness to install for, or none for all. */
export type PuniSkillsInstallInput = Omit<PuniSkillsInstallRequest, 'kind'>;

/** The command signatures of the skills group, by command path. */
export interface PuniSkillsCommandSignatures {
  readonly 'burokrat skills install': {
    readonly request: PuniSkillsInstallRequest;
    readonly input: PuniSkillsInstallInput;
    readonly output: PuniSkillsInstalled;
  };
}

/** The commands of the skills group, as the command line runs them. */
export type PuniSkillsCommandBindings = PuniCommandBindingTable<PuniSkillsCommandSignatures>;

/** What the skills module exports: the services of its commands, by command path. */
export interface PuniSkillsExports {
  readonly burokratSkillsServices: PuniServiceTable<PuniSkillsCommandSignatures>;
}
