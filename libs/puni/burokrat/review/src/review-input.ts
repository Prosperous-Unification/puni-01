import { isRecord, requireOnlyKeys } from '@puni-monorepo/shared-checkout';
import {
  parseReviewCriteria,
  type PuniReviewTemplates,
  stressTemplateId,
} from '@puni-monorepo/shared-records';
import type { PuniReviewBrief } from './contract';
import { refuseReview } from './failures';
import { describeCause } from '@puni-monorepo/shared-failures';

const defaultRunLimit = 5;

const snapshotRefs = 'refs/puni/snapshots/';

function isRefComponent(text: string): boolean {
  return (
    /^[A-Za-z0-9._-]+$/u.test(text) &&
    !text.startsWith('.') &&
    !text.endsWith('.') &&
    !text.includes('..') &&
    !text.endsWith('.lock')
  );
}

export function snapshotRefOf(runId: string): string {
  if (!isRefComponent(runId)) {
    refuseReview(
      `the run id ${JSON.stringify(runId)} cannot name a snapshot ref: use letters, digits, '.', '_' and '-', not starting or ending with '.', holding no '..' and not ending in '.lock'`,
    );
  }
  return `${snapshotRefs}${runId}`;
}

function readSnapshot(value: Record<string, unknown>) {
  const { snapshot, snapshotRef, snapshotCommit } = value;
  if (snapshot === undefined) {
    if (snapshotRef !== undefined || snapshotCommit !== undefined)
      refuseReview('review state holds a snapshotRef or snapshotCommit but no snapshot');
    return {};
  }
  if (typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/u.test(snapshot)) {
    refuseReview('snapshot must be a SHA-256 digest');
  }
  if (snapshotRef === undefined) {
    refuseReview(
      'review state holds a snapshot but no snapshotRef; it was started before reviews kept their snapshot under a ref, so start a new review',
    );
  }
  if (
    typeof snapshotRef !== 'string' ||
    !snapshotRef.startsWith(snapshotRefs) ||
    !isRefComponent(snapshotRef.slice(snapshotRefs.length))
  ) {
    refuseReview(`snapshotRef must be ${snapshotRefs}<run id>, the run id one valid ref component`);
  }
  if (typeof snapshotCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(snapshotCommit)) {
    refuseReview('snapshotCommit must be a full git commit hash');
  }
  return { snapshot, snapshotRef, snapshotCommit };
}

export function reviewText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    refuseReview(`${field} must be nonempty text`);
  return value.trim();
}

function settings(value: Record<string, unknown>) {
  const maxRuns = value['maxRuns'] === undefined ? defaultRunLimit : value['maxRuns'];
  if (typeof maxRuns !== 'number' || !Number.isSafeInteger(maxRuns) || maxRuns < 1) {
    refuseReview('maxRuns must be a positive integer');
  }
  const model = value['model'];
  const effort = value['effort'];
  return {
    subject: reviewText(value['subject'], 'subject'),
    instruction: reviewText(value['instruction'], 'instruction'),
    maxRuns,
    ...(model === undefined ? {} : { model: reviewText(model, 'model') }),
    ...(effort === undefined ? {} : { effort: reviewText(effort, 'effort') }),
  };
}

function templateReference(value: unknown) {
  if (!isRecord(value)) refuseReview('template must be an object with id and optional version');
  requireOnlyKeys(value, ['id', 'version'], 'template', refuseReview);
  const id = reviewText(value['id'], 'template.id');
  const version =
    value['version'] === undefined ? undefined : reviewText(value['version'], 'template.version');
  return { id, version };
}

function checkedCriteria(value: unknown) {
  try {
    return parseReviewCriteria(value);
  } catch (cause) {
    return refuseReview(describeCause(cause));
  }
}

export function readReviewRequest(value: unknown, root: string, templates: PuniReviewTemplates) {
  if (!isRecord(value)) refuseReview('review request must be a JSON object');
  requireOnlyKeys(
    value,
    ['subject', 'instruction', 'maxRuns', 'model', 'effort', 'criteria', 'template', 'workingTree'],
    'review request',
    refuseReview,
  );
  const base = settings(value);
  const workingTree = value['workingTree'] === undefined ? false : value['workingTree'];
  if (typeof workingTree !== 'boolean') refuseReview('workingTree must be true or false');
  const reference = value['template'];
  if (reference === undefined)
    return { ...base, criteria: checkedCriteria(value['criteria']), workingTree };
  if (value['criteria'] !== undefined) refuseReview('choose exactly one of criteria and template');
  const { id, version } = templateReference(reference);
  if (id === stressTemplateId)
    refuseReview(
      `template ${id} judges a goal or a plan, not code; run the review workflow with it`,
    );
  const { criteria, ...template } = templates.load(root, id, version);
  return { ...base, criteria, template, workingTree };
}

export function readReviewInput(value: unknown): PuniReviewBrief {
  if (!isRecord(value)) refuseReview('review state must hold a frozen input object');
  const root = reviewText(value['root'], 'root');
  const commit = reviewText(value['commit'], 'commit');
  if (!/^[a-f0-9]{40}$/u.test(commit)) refuseReview('commit must be a full git commit hash');
  const reference = value['template'];
  const template = reference === undefined ? undefined : templateReference(reference);
  if (template !== undefined && template.version === undefined)
    refuseReview('review state must pin its template version');
  return {
    ...settings(value),
    root,
    commit,
    criteria: checkedCriteria(value['criteria']),
    ...readSnapshot(value),
    ...(template?.version === undefined
      ? {}
      : { template: { id: template.id, version: template.version } }),
  };
}
