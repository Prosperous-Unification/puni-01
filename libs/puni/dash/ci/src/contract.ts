import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

interface PuniCiVersionRequest {
  readonly kind: 'dash ci version';
}

interface PuniCiVersion {
  /** Such as `2026.12.14-a05afce5`, and `2026.12.14-a05afce5-dirty` for a tree with changes. */
  readonly version: string;
}

export interface PuniTreeVersions {
  /** A git that does not start is `unstarted`; one that cannot read the commit or the tree, a `failure`. */
  versionOfTree(root: string): PuniOrFailure<PuniCiVersion> | { readonly unstarted: string };
}

export interface PuniDashCiCommandSignatures {
  readonly 'dash ci version': {
    readonly request: PuniCiVersionRequest;
    readonly input: Readonly<Record<string, never>>;
    readonly output: PuniCiVersion;
  };
}

export type PuniDashCiCommandBindings = PuniCommandBindingTable<PuniDashCiCommandSignatures>;

export interface PuniDashCiExports {
  readonly dashCiServices: PuniServiceTable<PuniDashCiCommandSignatures>;
}
