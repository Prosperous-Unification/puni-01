import { defineException } from 'application-exception';
import { rulesUpgradeCommand } from '@puni-monorepo/shared-checkout';

export const PuniRecordDirectoryInvalid = defineException({
  tag: 'puni/shared-records/RecordDirectoryInvalid',
  message: ({ directory }: { directory: string }) => `${directory} is not group/name`,
});

export const PuniRecordValueRefused = defineException({
  tag: 'puni/shared-records/RecordValueRefused',
  message: ({ key, problem, form }: { key: string; problem: string; form: string }) =>
    `${key} ${problem}; expected ${form}`,
});

export const PuniRecordKindUnpinned = defineException({
  tag: 'puni/shared-records/RecordKindUnpinned',
  message: ({ kind, since, pinned }: { kind: string; since: number; pinned: number }) =>
    `${kind} records are filed from rules version ${String(since)}, and puni.json pins ${String(pinned)}; fix: run ${rulesUpgradeCommand}, then rerun`,
});

export const PuniRecordTitleUnsluggable = defineException({
  tag: 'puni/shared-records/RecordTitleUnsluggable',
  message: ({ title }: { title: string }) =>
    `title ${JSON.stringify(title)} gives an empty file name; it needs at least one letter or digit`,
});

/** A record is never overwritten. */
export const PuniRecordExists = defineException({
  tag: 'puni/shared-records/RecordExists',
  message: ({ path }: { path: string }) =>
    `${path} already exists in the records repository; a record is never overwritten, so give another title or wait a day`,
});

export const PuniBodyFileMissing = defineException({
  tag: 'puni/shared-records/BodyFileMissing',
  message: ({ path }: { path: string }) => `the body file ${path} does not exist`,
});

export const PuniSupersededRecordRefused = defineException({
  tag: 'puni/shared-records/SupersededRecordRefused',
  message: ({ path, problem }: { path: string; problem: string }) =>
    `supersedes ${path} ${problem}`,
});

export const PuniRecordStatusRefused = defineException({
  tag: 'puni/shared-records/RecordStatusRefused',
  message: ({ path, problem }: { readonly path: string; readonly problem: string }) =>
    `${path} ${problem}`,
});

export const PuniRecordStatusMoveRefused = defineException({
  tag: 'puni/shared-records/RecordStatusMoveRefused',
  message: ({
    path,
    from,
    to,
    allowed,
  }: {
    readonly path: string;
    readonly from: string;
    readonly to: string;
    readonly allowed: readonly string[];
  }) =>
    `${path} cannot move from ${from} to ${to}; from ${from} a record moves only to ${allowed.join(' or ')}`,
});

export const PuniRecordBodyRefused = defineException({
  tag: 'puni/shared-records/RecordBodyRefused',
  message: ({ problem }: { problem: string }) => `body ${problem}`,
});

export const PuniReviewTemplateFailed = defineException({
  tag: 'puni/shared-records/ReviewTemplateFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniRecordFrontMatterUnreadable = defineException({
  tag: 'puni/shared-records/RecordFrontMatterUnreadable',
  message: ({ path }: { readonly path: string }) => `${path} has front matter that cannot be read`,
});

export function isRecordRefusal(caught: unknown): caught is Error {
  return (
    caught instanceof PuniRecordValueRefused ||
    caught instanceof PuniRecordKindUnpinned ||
    caught instanceof PuniRecordBodyRefused ||
    caught instanceof PuniRecordTitleUnsluggable ||
    caught instanceof PuniRecordExists ||
    caught instanceof PuniBodyFileMissing ||
    caught instanceof PuniSupersededRecordRefused ||
    caught instanceof PuniRecordStatusRefused ||
    caught instanceof PuniRecordStatusMoveRefused
  );
}

export function isRecordValuesRefusal(caught: unknown): boolean {
  return (
    caught instanceof PuniRecordExists ||
    caught instanceof PuniRecordTitleUnsluggable ||
    (caught instanceof PuniRecordValueRefused &&
      ['title', 'topics', 'summary'].includes(caught.details.key))
  );
}

export const PuniReviewRecordInvalid = defineException({
  tag: 'puni/shared-records/ReviewRecordInvalid',
  message: ({ reason }: { reason: string }) => reason,
});

/** Two final reviews share the file name a build report cites, so neither is guessed. */
export const PuniFinalReviewAmbiguous = defineException({
  tag: 'puni/shared-records/FinalReviewAmbiguous',
  message: ({ cited, paths }: { readonly cited: string; readonly paths: readonly string[] }) =>
    `the final review ${cited} is ambiguous: ${paths.join(' and ')} both have its file name`,
});

export const PuniRunLinkMissing = defineException({
  tag: 'puni/shared-records/RunLinkMissing',
  message: ({ reason }: { reason: string }) => reason,
});

/** A versioned handoff cannot substitute a different check receipt, leaf or plan digest. */
export const PuniReportEvidenceInvalid = defineException({
  tag: 'puni/shared-records/ReportEvidenceInvalid',
  message: ({ reason }: { readonly reason: string }) => reason,
});
