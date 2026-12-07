import { constant, object } from '@optique/core';
import { repositoryTypes } from '@puni-monorepo/shared-checkout';
import { formatFinding } from '@puni-monorepo/shared-failures';
import type { PuniRepoCommandBindings } from './contract';

/** `upgrade`: takes no options. */
export const repoUpgradeParser = object({ kind: constant('burokrat repo upgrade') });

/**
 * The `repo upgrade` command: the service raises the `rules` pin of the system-state repository
 * it stands in to the latest epoch this puni knows. Upgraded, this prints
 * `upgraded: rules epoch <old> -> <new>` and returns 0; already at the latest, one `ok: ` line
 * saying so and 0. When a repository of the project fails the latest rules it prints, for each
 * such repository, its findings as `check` does and a `fail: ` line naming it, then the line
 * saying the pin stays, and returns 1: nothing changed.
 */
export const repoUpgradeCommandBinding: PuniRepoCommandBindings['burokrat repo upgrade'] = {
  input: () => ({}),
  print(outcome, io) {
    switch (outcome.kind) {
      case 'upgraded':
        io.stdout(`upgraded: rules epoch ${String(outcome.from)} -> ${String(outcome.to)}\n`);
        return 0;
      case 'current':
        io.stdout(
          `ok: rules epoch ${String(outcome.epoch)} is already the latest this puni knows\n`,
        );
        return 0;
      case 'failing': {
        const { findings, from, to } = outcome;
        const blocks = repositoryTypes.flatMap((type) => {
          const found = findings[type];
          if (found.length === 0) return [];
          const noun = found.length === 1 ? 'finding' : 'findings';
          return [
            ...found.map(formatFinding),
            `fail: ${type} at rules epoch ${String(to)}, ${String(found.length)} ${noun}.`,
          ];
        });
        io.stdout(`${blocks.join('\n')}\npuni.json stays at rules epoch ${String(from)}.\n`);
        return 1;
      }
    }
  },
};
