import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause, isSyntaxError } from '@puni-monorepo/shared-failures';
import { legacyLeafOutcomeOf } from '@puni-monorepo/shared-plan';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type { PuniLeafJournalsResource } from './contract';
import { PuniLeafJournalUnreadable } from './failures';

export interface PuniLeafJournalsRequirements {
  readonly fileSystem: PuniFileSystem;
}

/**
 * Reads a build's `leaves.json` as the leaf runner writes it, each entry by the shared plan
 * library's rule for retained journals (`legacyLeafOutcomeOf`): a known refusal count adds that many refused
 * attempts, an indeterminate one names its leaf and adds nothing, and a stopped leaf counts once.
 */
export function createLeafJournals({
  fileSystem,
}: PuniLeafJournalsRequirements): PuniLeafJournalsResource {
  return {
    read(path) {
      const unreadable = (reason: string, cause?: unknown) =>
        new PuniLeafJournalUnreadable({ details: { path, reason }, cause });
      if (fileSystem.stat(path, 'follow') === 'absent') return undefined;
      let held: unknown;
      try {
        held = JSON.parse(fileSystem.readText(path));
      } catch (cause) {
        if (isSyntaxError(cause)) throw unreadable('it is not valid JSON', cause);
        throw unreadable(describeCause(cause), cause);
      }
      if (!isRecord(held)) throw unreadable('it holds no object of leaves');
      let refusedAttempts = 0;
      let stoppedLeaves = 0;
      const indeterminateLeaves: string[] = [];
      for (const [number, entry] of Object.entries(held)) {
        const failures = isRecord(entry) ? entry['failures'] : undefined;
        if (
          !isRecord(entry) ||
          typeof failures !== 'number' ||
          typeof entry['state'] !== 'string'
        ) {
          throw unreadable(`its leaf ${number} has no state and failure count`);
        }
        const { refusals, isStopped } = legacyLeafOutcomeOf({ state: entry['state'], failures });
        if (refusals.kind === 'indeterminate') indeterminateLeaves.push(number);
        else refusedAttempts += refusals.count;
        if (isStopped) stoppedLeaves += 1;
      }
      return { refusedAttempts, stoppedLeaves, indeterminateLeaves: indeterminateLeaves.sort() };
    },
  };
}
