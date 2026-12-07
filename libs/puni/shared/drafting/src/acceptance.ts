import type {
  PuniStoredAcceptance,
  PuniStoredDraftReview,
  PuniStoredReplyStamp,
} from '@puni-monorepo/shared-records';
import { acceptanceModeSchemaText } from '@puni-monorepo/shared-planning';
import { type } from 'arktype';
import { readFiledSettings, waivedAcceptanceOf } from './drafted-settings';

const withAcceptance = type({ acceptance: acceptanceModeSchemaText });

interface KeptAcceptance {
  readonly acceptance: PuniStoredAcceptance;
  readonly reviews: readonly PuniStoredDraftReview[];
  readonly rounds: readonly PuniStoredReplyStamp[];
  readonly settings: unknown;
}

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
