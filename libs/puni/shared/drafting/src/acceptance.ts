import type { StoredAcceptance, StoredReview } from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { readFiledSettings, waive } from './drafted-settings';

const withAcceptance = type({ acceptance: "'owner' | 'waived'" });

/** What an accepted document keeps of how it was accepted. */
interface KeptAcceptance {
  readonly acceptance: StoredAcceptance;
  readonly reviews: readonly StoredReview[];
  readonly settings: unknown;
}

/**
 * Why the acceptance a document keeps is not one of what it holds, whose digest is `digest`; nothing
 * when it is. An owner's names that digest and repeats the last review, which accepts it. A waiver
 * names the settings file that the document keeps its settings from, and that waives acceptance.
 */
export function judgeAcceptance(
  workflow: string,
  { acceptance, reviews, settings }: KeptAcceptance,
  digest: string,
): string | undefined {
  if (acceptance.kind === 'owner') {
    if (acceptance.digest !== digest) {
      return `its owner accepted ${acceptance.digest}, and it holds ${digest}`;
    }
    const last = reviews.at(-1);
    const isSame =
      last?.verdict === 'accept' &&
      last.digest === digest &&
      last.by.kind === acceptance.by.kind &&
      last.by.id === acceptance.by.id;
    return isSame ? undefined : 'its last review is not the acceptance it names';
  }
  const read = readFiledSettings(workflow, withAcceptance, settings);
  if ('problem' in read) return `its settings: ${read.problem}`;
  const waived = waive(read.settings, acceptance.irreversible);
  if (waived?.kind !== 'waived') return 'its settings do not waive acceptance';
  const { path, commit, digest: file } = acceptance.settings;
  return path === waived.settings.path &&
    commit === waived.settings.commit &&
    file === waived.settings.digest
    ? undefined
    : 'its settings are not those its waiver names';
}
