import type { PuniCallStop, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';

export const skillsPlatforms = ['codex', 'claude', 'gemini', 'copilot', 'cursor'] as const;

export interface PuniSkillsInstallRequest {
  readonly kind: 'burokrat skills install';
  readonly platform?: (typeof skillsPlatforms)[number] | undefined;
}

/** Newly installed paths and earlier shipped copies upgraded in their existing locations. */
export interface PuniSkillsInstalled {
  readonly kind: 'installed';
  readonly created: readonly string[];
  readonly updated: readonly string[];
  /** Paths to retired skills found during installation and left for the owner to inspect. */
  readonly legacy: readonly string[];
}

interface PuniSkillsRouteRequest {
  readonly kind: 'burokrat skills route';
}

/** No directive outside a PUNI checkout, or without the router in a repository that cannot install it. */
export interface PuniSkillsRouted {
  readonly kind: 'routed';
  readonly directive: string | undefined;
}

export type PuniRouteDirectives = (cwd: string) => PuniSkillsRouted;

type PuniSkillsInstallOutcome = PuniSkillsInstalled | PuniCallStop;

export type PuniSkillsInstaller = (
  cwd: string,
  platform: PuniSkillsInstallRequest['platform'],
) => PuniSkillsInstallOutcome;

export type PuniSkillsDefect = Extract<PuniCallStop, { kind: 'defective' }>;

export interface PuniRouteHooksResource {
  /**
   * Claude Code's hook goes in the committed `.claude/settings.json`. Codex trusts a hook by file
   * path, so a checkout's own would need trust in every worktree: its hook and trust go in the
   * user's Codex home. Checks every file; writes only on `apply`.
   */
  plan(
    root: string,
    platform: PuniSkillsInstallRequest['platform'],
  ): PuniPlannedHooks | PuniSkillsDefect;
}

interface PuniPlannedHooks {
  apply(): Pick<PuniSkillsInstalled, 'created' | 'updated'>;
}

export interface PuniSkillFilesResource {
  /** Checks all selected destinations before installing or updating a shipped router. */
  install(root: string, platform: PuniSkillsInstallRequest['platform']): PuniSkillsInstallOutcome;
}

export interface PuniSkillsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
}

type PuniSkillsInstallInput = Omit<PuniSkillsInstallRequest, 'kind'>;

export interface PuniSkillsCommandSignatures {
  readonly 'burokrat skills install': {
    readonly request: PuniSkillsInstallRequest;
    readonly input: PuniSkillsInstallInput;
    readonly output: PuniSkillsInstalled;
  };
  readonly 'burokrat skills route': {
    readonly request: PuniSkillsRouteRequest;
    readonly input: Readonly<Record<string, never>>;
    readonly output: PuniSkillsRouted;
  };
}

export type PuniSkillsCommandBindings = PuniCommandBindingTable<PuniSkillsCommandSignatures>;

export interface PuniSkillsExports {
  readonly burokratSkillsServices: PuniServiceTable<PuniSkillsCommandSignatures>;
}
