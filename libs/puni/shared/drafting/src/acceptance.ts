import type {
  PuniStoredAcceptance,
  PuniStoredDraftReview,
  PuniStoredReplyStamp,
} from '@puni-monorepo/shared-records';
import { acceptanceModeSchemaText } from '@puni-monorepo/shared-planning';
import { type } from 'arktype';
import { readFiledSettings, waivedAcceptanceOf } from './drafted-settings';

const withAcceptance = type({ acceptance: acceptanceModeSchemaText });

/** What an accepted document keeps of how it was accepted. */
interface KeptAcceptance {
  readonly acceptance: PuniStoredAcceptance;
  readonly reviews: readonly PuniStoredDraftReview[];
  readonly rounds: readonly PuniStoredReplyStamp[];
  readonly settings: unknown;
}

/**
 * Why the acceptance a document keeps is not one of what it holds, whose digest is `digest`; nothing
 * when it is. An owner's is a person's, names that digest and repeats the last review, which accepts
 * it, and whose reply the last stamp says was handed out and made by them. A waiver names the settings file
 * that the document keeps its settings from, and that waives acceptance.
 */
export function judgeAcceptance(
  workflow: string,
  { acceptance, reviews, rounds, settings }: KeptAcceptance,
  digest: string,
): string | undefined {
  if (acceptance.kind === 'owner') {
    if (acceptance.by.kind !== 'person') {
      return `its owner is the ${acceptance.by.kind} ${acceptance.by.id}, not a person`;
    }
    if (acceptance.digest !== digest) {
      return `its owner accepted ${acceptance.digest}, and it holds ${digest}`;
    }
    const last = reviews.at(-1);
    const isSame =
      last?.verdict === 'accept' &&
      last.digest === digest &&
      last.by.kind === acceptance.by.kind &&
      last.by.id === acceptance.by.id;
    if (!isSame) return 'its last review is not the acceptance it names';
    const made = rounds.at(-1);
    const isStamped =
      made?.node === 'review' &&
      made.made.kind === 'handedOut' &&
      made.actor.kind === acceptance.by.kind &&
      made.actor.id === acceptance.by.id;
    return isStamped ? undefined : 'its last stamp is of no review handed out to its owner';
  }
  const read = readFiledSettings(workflow, withAcceptance, settings);
  if ('problem' in read) return `its settings: ${read.problem}`;
  const waived = waivedAcceptanceOf(read.settings, acceptance.irreversible);
  if (waived?.kind !== 'waived') return 'its settings do not waive acceptance';
  const { path, commit, digest: file } = acceptance.settings;
  return path === waived.settings.path &&
    commit === waived.settings.commit &&
    file === waived.settings.digest
    ? undefined
    : 'its settings are not those its waiver names';
}
