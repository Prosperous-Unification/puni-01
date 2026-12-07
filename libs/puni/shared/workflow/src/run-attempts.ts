import type { PuniRunSubject } from './contract';
import { refuseWorkflow } from './failures';

/** Refuses `subject` unless its ids are nonempty and its revision a whole number from 0. */
export function judgeSubject(subject: PuniRunSubject | undefined): void {
  if (subject === undefined) return;
  const ids = [subject.projectId, subject.workPackageId, subject.workItemId];
  if (ids.some((id) => id.trim() === '')) {
    refuseWorkflow('a run subject needs a project id, a work package id and a work item id');
  }
  if (!Number.isSafeInteger(subject.projectRevision) || subject.projectRevision < 0) {
    refuseWorkflow(
      `the project revision ${String(subject.projectRevision)} is not a whole number from 0`,
    );
  }
}
