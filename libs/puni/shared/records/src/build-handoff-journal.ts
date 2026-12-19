import { join } from 'node:path';
import { canonicalJson } from '@puni-monorepo/shared-workflow';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { scrubbedFields } from '@puni-monorepo/shared-failures';
import {
  checkedPullRequestSchema,
  isBuildReport,
  type PuniCheckedPullRequest,
  type PuniBuildReport,
} from './build-report';
import { PuniReportEvidenceInvalid } from './failures';

/** Private, atomic evidence for a single plan digest, including its publication state. */
export function handoffJournal(
  files: {
    readText(path: string): string | undefined;
    writeText(path: string, text: string): void;
  },
  directory: string,
  digest: string,
) {
  const pathOf = (number: string) => join(directory, digest, 'checked', number + '.json');
  const path = join(directory, digest, 'publication.json');
  const publication = () => {
    const saved = files.readText(path);
    if (saved === undefined) return undefined;
    const entry: unknown = JSON.parse(saved);
    if (
      !isRecord(entry) ||
      !isBuildReport(entry['report']) ||
      entry['report'].schema !== 'puni.assessment/6' ||
      entry['report'].plan.digest !== digest ||
      !['pending', 'published'].includes(String(entry['status']))
    )
      throw new PuniReportEvidenceInvalid({
        details: { reason: `invalid publication receipt at ${path}` },
      });
    return { status: entry['status'], report: entry['report'] };
  };
  function checkedReceipt(number: string) {
    const path = pathOf(number);
    const text = files.readText(path);
    const receipt =
      text === undefined ? undefined : checkedPullRequestSchema.assert(JSON.parse(text));
    if (receipt && receipt.number !== number)
      throw new PuniReportEvidenceInvalid({
        details: { reason: `the checked receipt at ${path} names another leaf` },
      });
    return receipt;
  }
  function savePublication(status: 'pending' | 'published', report: PuniBuildReport) {
    const previous = publication();
    if (previous && canonicalJson(report) !== canonicalJson(previous.report))
      throw new PuniReportEvidenceInvalid({
        details: { reason: 'the handoff contradicts its publication receipt' },
      });
    if (previous?.status === 'published' || previous?.status === status) return;
    files.writeText(path, JSON.stringify(scrubbedFields({ status, report })));
  }
  function saveChecked(receipt: PuniCheckedPullRequest) {
    checkedPullRequestSchema.assert(receipt);
    files.writeText(pathOf(receipt.number), JSON.stringify(scrubbedFields(receipt)));
  }
  return {
    publication,
    checkedReceipt,
    saveChecked,
    markPublished(report: PuniBuildReport) {
      savePublication('published', report);
    },
    savePendingPublication(
      report: Extract<PuniBuildReport, { schema: 'puni.assessment/6' }>,
      evidence?: { origin: 'completion-commit' },
    ) {
      for (const { merged, ...checked } of report.deliveries) {
        const local = checkedReceipt(checked.number);
        if (!local && evidence?.origin === 'completion-commit') {
          // Rehydrate from the original committed handoff so a second interruption can retry.
          saveChecked(checked);
        } else if (!local || canonicalJson(local) !== canonicalJson(checked)) {
          throw new PuniReportEvidenceInvalid({
            details: {
              reason: `the saved check outcomes contradict the handoff for ${checked.pull} landed at ${merged}`,
            },
          });
        }
      }
      savePublication('pending', report);
    },
  };
}
