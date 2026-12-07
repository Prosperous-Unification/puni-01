import { isAbsolute, relative, resolve, sep } from 'node:path';
import { PuniCheckoutPathRefused } from '@puni-monorepo/shared-checkout';
import {
  authorOf,
  formatReviewBody,
  PuniRecordExists,
  PuniRecordTitleUnsluggable,
  PuniRecordValueRefused,
  refusesRecordValues,
  PuniReviewTemplateFailed,
  runLinkOf,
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
import { readReviewRequest } from './review-input';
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

/** Controls the ordered review tasks and files the final scored record into the private checkout. */
export function createJournaledReview({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  reviewTemplates,
  reviewJournal,
  reviewSource,
}: PuniReviewRequirements & {
  readonly reviewJournal: PuniReviewJournalResource;
  readonly reviewSource: PuniReviewSourceResource;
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
    start(cwd, request) {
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
      const input = { ...settings, root, ...reviewSource.capture(root, workingTree) };
      reviewJournal.create(path, input);
      return openReview(input).task;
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
      const { input, found, progress } = reopen(cwd, request.state);
      const { completed } = request;
      const { task } =
        completed === undefined
          ? progress
          : completeReview(input, completed.runs, completed.findings);
      if (task.kind !== 'complete')
        refuseReview(`finish the ${task.kind} step before filing this review`);
      const records = checkoutRegistry.resolve(found, 'system-records');
      try {
        const path = recordsCatalog.file(checkoutFiles.open(records.root, records.type), {
          kind: task.template === undefined ? 'finding' : 'assessment-review',
          title: request.title,
          topics: request.topics,
          summary: request.summary,
          commit: input.commit,
          rules: found.registry.rules,
          author,
          body: formatReviewBody(run === undefined ? task : { ...task, run }),
        });
        return { path, findings: task.findings };
      } catch (cause) {
        if (
          cause instanceof PuniRecordExists ||
          cause instanceof PuniRecordValueRefused ||
          cause instanceof PuniRecordTitleUnsluggable
        ) {
          refuseReview(cause.message, refusesRecordValues(cause) ? 'record-values' : undefined);
        }
        throw cause;
      }
    },
  };
}

/**
 * Runs `work`, answering its result: a refused review is thrown as `PuniServiceCallRefused`, a journal,
 * source, template or checkout path that cannot be used as `PuniServiceCallDefective`.
 */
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

/**
 * The services of the review group. Each is named by its command path and works from the call's
 * workspace root, where relative request, journal and result paths are read; a refusal is thrown
 * as `PuniServiceCallRefused`, a defective input as `PuniServiceCallDefective`.
 */
export function createReviewServices({
  journaledReview,
}: {
  readonly journaledReview: PuniJournaledReview;
}): PuniServiceTable<PuniReviewCommandSignatures> {
  return {
    'burokrat review start': serviceOf('burokrat review start', (root, input) =>
      answer(() => journaledReview.start(root, input)),
    ),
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
