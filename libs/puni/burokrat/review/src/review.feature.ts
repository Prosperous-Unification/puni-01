import { isAbsolute, relative, resolve, sep } from 'node:path';
import { PuniCheckoutPathRefused } from '@puni-monorepo/shared-checkout';
import {
  authorOf,
  formatRecordPoints,
  formatReviewBody,
  PuniReviewTemplateFailed,
  runLinkOf,
  slugifyTitle,
} from '@puni-monorepo/shared-records';
import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type {
  PuniPooledFinding,
  PuniReviewJournalResource,
  PuniReviewCommandSignatures,
  PuniReviewRequirements,
  PuniReviewSourceResource,
  PuniJournaledReview,
} from './contract';
import { refuseReview, PuniReviewInputFailed, PuniReviewRefused } from './failures';
import { fileReview } from './review-filing';
import { readReviewRequest, snapshotRefOf } from './review-input';
import { advanceReview, completeReview, openReview } from './review-progress';

function journalPath(cwd: string, path: string, root: string, needsOutside: boolean): string {
  const absolute = resolve(cwd, path);
  const local = relative(root, absolute);
  const outside = isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`);
  if (needsOutside && !outside) {
    refuseReview('put the review journal outside the code checkout for a working tree review');
  }
  return absolute;
}

export function createJournaledReview({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  remoteRecords,
  reviewTemplates,
  reviewJournal,
  reviewSource,
  ids,
  clock,
}: PuniReviewRequirements & {
  readonly reviewJournal: PuniReviewJournalResource;
  readonly reviewSource: PuniReviewSourceResource;
  readonly ids: { unique(): string };
  readonly clock: { now(): Date };
}): PuniJournaledReview {
  function reopen(cwd: string, location: string) {
    const found = checkoutRegistry.locate(cwd);
    const root = checkoutRegistry.resolve(found, 'system-state').root;
    const path = resolve(cwd, location);
    const { input, results } = reviewJournal.read(path);
    if (input.root !== root) refuseReview('the review journal belongs to another code checkout');
    journalPath(cwd, location, root, input.snapshot !== undefined);
    reviewSource.verify(input);
    const initial: { progress: ReturnType<typeof openReview>; pool: readonly PuniPooledFinding[] } =
      {
        progress: openReview(input),
        pool: [],
      };
    const current = results.reduce<typeof initial>(
      (state, response) => advanceReview(input, state.progress, state.pool, response),
      initial,
    );
    return { ...current, found, input, path, index: results.length };
  }

  return {
    start(cwd, request, runId) {
      const found = checkoutRegistry.locate(cwd);
      const { root } = checkoutRegistry.resolve(found, 'system-state');
      const { workingTree, ...settings } = readReviewRequest(
        'requested' in request
          ? request.requested
          : reviewJournal.readInput(resolve(cwd, request.request)),
        root,
        reviewTemplates,
      );
      const path = journalPath(cwd, request.state, root, workingTree);
      if (!workingTree) {
        return reviewJournal.runLocked(path, () => {
          const input = { ...settings, root, commit: reviewSource.head(root) };
          reviewJournal.create(path, input);
          return openReview(input).task;
        });
      }
      const id = runId ?? ids.unique();
      const ref = snapshotRefOf(id);
      return reviewJournal.runLocked(path, () => {
        const stopped = reviewJournal.startIntent(path);
        if (stopped !== undefined) {
          const isFinished = reviewJournal.isJournal(path);
          if (!isFinished) reviewSource.release(stopped.root, stopped.ref, stopped.snapshotCommit);
          reviewJournal.removeStartIntent(path);
          if (isFinished) refuseReview(`${path} already exists`);
        }
        const commit = reviewSource.head(root);
        const { snapshot, snapshotCommit } = reviewSource.capture(root, commit, {
          runId: id,
          nonce: ids.unique(),
        });
        const input = { ...settings, root, commit, snapshot, snapshotRef: ref, snapshotCommit };
        reviewJournal.writeStartIntent(path, { runId: id, root, ref, snapshotCommit });
        try {
          reviewSource.publish(root, ref, snapshotCommit);
        } catch (cause) {
          reviewJournal.removeStartIntent(path);
          throw cause;
        }
        try {
          reviewJournal.create(path, input);
        } catch (cause) {
          reviewSource.release(root, ref, snapshotCommit);
          reviewJournal.removeStartIntent(path);
          throw cause;
        }
        reviewJournal.removeStartIntent(path);
        return openReview(input).task;
      });
    },
    next(cwd, request) {
      return reopen(cwd, request.state).progress.task;
    },
    submit(cwd, request) {
      const { input, progress, pool, path, index } = reopen(cwd, request.state);
      const response =
        'response' in request
          ? request.response
          : reviewJournal.readInput(resolve(cwd, request.responseFile));
      const next = advanceReview(input, progress, pool, response);
      reviewJournal.append(path, index, response);
      return next.progress.task;
    },
    file(cwd, request, author, run) {
      const parts = {
        reviewJournal,
        recordsCatalog,
        checkoutFiles,
        ...(request.destination === 'publication' ? { remoteRecords } : {}),
        release: (root: string, ref: string, snapshotCommit: string) => {
          reviewSource.release(root, ref, snapshotCommit);
        },
      };
      return fileReview(parts, resolve(cwd, request.state), () => {
        const { input, found, progress } = reopen(cwd, request.state);
        const { completed } = request;
        // A review the workflow completed proves its bugs, and files its points even when none.
        const proving =
          completed === undefined
            ? undefined
            : ({ points: completed.points ?? [], mark: 'bug-proofs' } as const);
        const { task } =
          completed === undefined
            ? progress
            : completeReview(input, completed.runs, completed.findings, proving);
        if (task.kind !== 'complete')
          refuseReview(`finish the ${task.kind} step before filing this review`);
        const records = checkoutRegistry.resolve(found, 'system-records');
        const filing = ids.unique();
        const review = formatReviewBody(
          { ...task, filing, ...(run === undefined ? {} : { run }) },
          proving === undefined ? {} : { ...proving, commit: input.commit },
        );
        const createdAt = clock.now().toISOString();
        return {
          filing,
          draft: {
            kind: task.template === undefined ? 'finding' : 'assessment-review',
            title: request.title,
            // A workflow's rerun, such as a build's final review after a fix, files beside its earlier review of that day.
            ...(completed === undefined ? {} : { suffix: slugifyTitle(filing.slice(0, 8)) }),
            topics: request.topics,
            summary: request.summary,
            commit: input.commit,
            rules: found.registry.rulesVersion,
            author,
            body:
              proving === undefined ? review : `${review}\n\n${formatRecordPoints(proving.points)}`,
            date: createdAt.slice(0, 10),
            createdAt,
          },
          records: { root: records.root, type: records.type },
          findings: task.findings,
        };
      });
    },
  };
}

function answer<Output>(work: () => Output): Output {
  try {
    return work();
  } catch (cause) {
    if (cause instanceof PuniReviewRefused)
      return refuseCall(cause.message, cause, cause.details.repair);
    if (
      cause instanceof PuniReviewInputFailed ||
      cause instanceof PuniReviewTemplateFailed ||
      cause instanceof PuniCheckoutPathRefused
    ) {
      return defectCall(cause.message, cause);
    }
    throw cause;
  }
}

export function createReviewServices({
  journaledReview,
}: {
  readonly journaledReview: PuniJournaledReview;
}): PuniServiceTable<PuniReviewCommandSignatures> {
  return {
    'burokrat review start': {
      name: 'burokrat review start',
      run: ({ input, env }) =>
        Promise.resolve().then(() => ({
          output: answer(() => journaledReview.start(env.workspace.root, input, env.run?.runId)),
        })),
    },
    'burokrat review next': serviceOf('burokrat review next', (root, input) =>
      answer(() => journaledReview.next(root, input)),
    ),
    'burokrat review submit': serviceOf('burokrat review submit', (root, input) =>
      answer(() => journaledReview.submit(root, input)),
    ),
    'burokrat review file': {
      name: 'burokrat review file',
      run: ({ input, env }) =>
        Promise.resolve().then(() => ({
          output: answer(() =>
            journaledReview.file(
              env.workspace.root,
              input,
              authorOf(env),
              env.run === undefined ? undefined : runLinkOf(env),
            ),
          ),
        })),
    },
  };
}
