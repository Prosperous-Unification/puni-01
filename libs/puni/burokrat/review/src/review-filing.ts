import type { PuniCheckoutFiles, PuniCheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import {
  formatRecord,
  hasStatus,
  isRecordValuesRefusal,
  PuniRecordExists,
  PuniRecordTitleUnsluggable,
  PuniRecordValueRefused,
  PuniReviewRecordInvalid,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
  readFiledReview,
  readRecordFields,
  statusFieldsOf,
} from '@puni-monorepo/shared-records';
import type {
  PuniFiledReview,
  PuniReviewFilingClaim,
  PuniReviewJournalResource,
  PuniReviewSourceResource,
} from './contract';
import { PuniReviewInputFailed, refuseReview } from './failures';

function draftOf({ draft }: PuniReviewFilingClaim) {
  return { ...draft, createdAt: new Date(draft.createdAt) };
}

// The record the catalog writes for `claim`: the front matter for its fields and the stamps the
// catalog builds at its pinned instant, a blank line, then its body with trailing whitespace
// trimmed and one final newline.
function storedText(claim: PuniReviewFilingClaim): string {
  const draft = draftOf(claim);
  const { kind, title, date, commit, topics, summary, rules, body } = draft;
  const isStamped = hasStatus(rules);
  const stamps = isStamped ? statusFieldsOf(draft, draft.createdAt) : undefined;
  return formatRecord(
    readRecordFields({ kind, title, date, commit, topics, summary, stamps, isYaml: isStamped }),
    body.trimEnd(),
  );
}

export function isClaimedRecord(text: string, claim: PuniReviewFilingClaim): boolean {
  try {
    if (readFiledReview(text).review.filing !== claim.filing) return false;
  } catch (cause) {
    if (cause instanceof PuniReviewRecordInvalid) return false;
    throw cause;
  }
  return text === storedText(claim);
}

/** Prepare the publication bytes under a journaled filing claim so a retry keeps the same record. */
export function fileReview(
  {
    reviewJournal,
    recordsCatalog,
    checkoutFiles,
    remoteRecords,
    release,
  }: {
    readonly reviewJournal: PuniReviewJournalResource;
    readonly recordsCatalog: PuniRecordsCatalog;
    readonly checkoutFiles: PuniCheckoutFilesResource;
    readonly remoteRecords?: PuniRemoteRecords;
    readonly release: PuniReviewSourceResource['release'];
  },
  path: string,
  claimFiling: () => PuniReviewFilingClaim,
): PuniFiledReview {
  return reviewJournal.runLocked(path, () => {
    const filed = reviewJournal.filedReview(path);
    if (filed !== undefined) return filed;
    const { input } = reviewJournal.read(path);
    const resumed = reviewJournal.filingClaim(path);
    const claim = resumed ?? claimFiling();
    if (resumed === undefined) reviewJournal.writeFilingClaim(path, claim);
    const { root, type } = claim.records;
    const file = (files: PuniCheckoutFiles): PuniFiledReview => {
      if (files.describe('.') !== 'directory') {
        throw new PuniReviewInputFailed({
          details: {
            reason: `the records checkout ${root} this review's filing claimed no longer opens; restore it and file again`,
          },
        });
      }
      let record: string;
      try {
        record = recordsCatalog.file(files, draftOf(claim));
      } catch (cause) {
        const taken = cause instanceof PuniRecordExists ? cause.details.path : undefined;
        if (
          resumed !== undefined &&
          taken !== undefined &&
          isClaimedRecord(files.readText(taken), claim)
        ) {
          record = taken;
        } else if (
          cause instanceof PuniRecordExists ||
          cause instanceof PuniRecordValueRefused ||
          cause instanceof PuniRecordTitleUnsluggable
        ) {
          reviewJournal.removeFilingClaim(path);
          return refuseReview(
            cause.message,
            isRecordValuesRefusal(cause) ? 'record-values' : undefined,
          );
        } else {
          throw cause;
        }
      }
      return {
        path: record,
        findings: claim.findings,
        ...(remoteRecords === undefined ? {} : { text: files.readText(record) }),
      };
    };
    const done =
      remoteRecords === undefined
        ? file(checkoutFiles.open(root, type))
        : remoteRecords.read(root, file);
    reviewJournal.writeFiledReview(path, done);
    if (input.snapshotRef !== undefined && input.snapshotCommit !== undefined) {
      try {
        release(input.root, input.snapshotRef, input.snapshotCommit);
      } catch (cause) {
        throw new PuniReviewInputFailed({
          details: { reason: `${done.path} is filed, but ${describeCause(cause)}` },
          cause,
        });
      }
    }
    return done;
  });
}
