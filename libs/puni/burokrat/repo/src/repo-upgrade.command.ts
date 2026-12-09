import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, object } from '@optique/core';
import { repositoryTypes, rulesVersionKey } from '@puni-monorepo/shared-checkout';
import { formatFinding } from '@puni-monorepo/shared-failures';
import type { PuniRepoCommandBindings } from './contract';

export const repoUpgradeParser = object({ kind: constant('burokrat repo upgrade') });

export const repoUpgradeCommandBinding: PuniRepoCommandBindings['burokrat repo upgrade'] = {
  input: () => ({}),
  print(outcome, io) {
    switch (outcome.kind) {
      case 'upgraded':
        io.stdout(`upgraded: rules version ${String(outcome.from)} -> ${String(outcome.to)}\n`);
        return puniExitCodes.done.code;
      case 'current':
        io.stdout(
          `ok: rules version ${String(outcome.rulesVersion)} is already the latest this puni knows${outcome.rekeyedFrom === undefined ? '' : `; puni.json now pins it under ${rulesVersionKey}, not ${outcome.rekeyedFrom}`}\n`,
        );
        return puniExitCodes.done.code;
      case 'failing': {
        const { findings, from, to } = outcome;
        const blocks = repositoryTypes.flatMap((type) => {
          const found = findings[type];
          if (found.length === 0) return [];
          const noun = found.length === 1 ? 'finding' : 'findings';
          return [
            ...found.map(formatFinding),
            `fail: ${type} at rules version ${String(to)}, ${String(found.length)} ${noun}.`,
          ];
        });
        io.stdout(`${blocks.join('\n')}\npuni.json stays at rules version ${String(from)}.\n`);
        return puniExitCodes.failed.code;
      }
    }
  },
};
