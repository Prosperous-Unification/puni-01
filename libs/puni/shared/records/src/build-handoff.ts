import { PuniReportEvidenceInvalid } from './failures';
import { type } from 'arktype';
import { digestSchema, textSchemaText } from './document-parts';
import type { PuniPlanForm2 } from './plan-form-2';
import type { PuniBuildReport, PuniCheckedPullRequest } from './build-report';
import type { readFiledReview } from './review-markdown';

const handoffSettingsSchema = type({
  source: 'string',
  commit: 'string | null',
  digest: digestSchema,
  strictnessSettings: { owner: { 'sourceMergeGrant?': { ownerDecisionRef: textSchemaText } } },
});

/** Decision and outstanding work references from the accepted plan identified by the report digest. */
export function handoffReferences(
  plan: Extract<PuniPlanForm2, { schema: 'puni.plan/9'; outcome: 'accepted' }>,
) {
  const decisions = plan.points.flatMap(({ id, title, resolution, options }) => {
    if (!resolution) return [];
    const choice = options.find(({ id }) => id === resolution.option)?.text;
    return [
      `${resolution.by} ${id}${resolution.round ? ' ' + resolution.round : ''} — ${title} ${choice ?? resolution.text ?? resolution.outcome}. ${resolution.reason}`,
    ];
  });
  const pin = handoffSettingsSchema.assert(plan.settings);
  decisions.unshift(
    `Plan settings ${pin.source}${pin.commit ? ' at ' + pin.commit : ''} (digest ${pin.digest})`,
  );
  if (pin.strictnessSettings.owner.sourceMergeGrant)
    decisions.push(
      `Standing grant — ${pin.strictnessSettings.owner.sourceMergeGrant.ownerDecisionRef}`,
    );
  if (plan.mergeDecision)
    decisions.push(
      `Personal merge instruction ${plan.mergeDecision.round} — ${plan.mergeDecision.words}`,
    );
  const { acceptance } = plan;
  return {
    decisions,
    followUp: [
      ...plan.points
        .filter(({ resolution }) => !resolution || resolution.outcome === 'deferred')
        .map(({ id, title }) => `${id} — ${title}`),
      ...(acceptance.kind === 'waived'
        ? acceptance.irreversible.map(
            (id) => `Unreviewed irreversible choice ${id} — waiver at ${acceptance.settings.path}`,
          )
        : []),
    ],
  };
}

/** Open findings retain their identifiers in the cited final review. */
export const reviewFollowUp = (filed: ReturnType<typeof readFiledReview>) =>
  filed.review.findings.map(({ id, title, improvement }) => `${id} — ${title}. ${improvement}`);

/** The owner reads the recorded outcomes even when main has advanced since the proving review. */
export function ownerHandoff(report: PuniBuildReport): string {
  if (report.schema !== 'puni.assessment/6') return `The build of ${report.plan.path}.`;
  return [
    '## Owner review',
    `Accepted plan ${report.plan.path} (digest ${report.plan.digest})`,
    `Delivery target ${report.target.repository} (${report.target.branch}).`,
    `Merge authority — ${report.authority}`,
    ...report.deliveries.flatMap(({ number, pull, candidate, checkedHead, checks, merged }) => [
      `### Leaf ${number} — ${pull}`,
      `Independently scored candidate ${candidate}. Checked head ${checkedHead}. Landed revision ${merged}.`,
      ...checks.map(
        ({ name, outcome, link, state, workflow }) =>
          `Required check ${workflow ? workflow + ' / ' : ''}${name} — ${outcome}${state ? ' (' + state + ')' : ''}${link ? ' (' + link + ')' : ''}`,
      ),
    ]),
    `Proving review ${report.review.record} at ${report.review.revision}. Whole gate passed at ${report.gate.revision}.`,
    '### Decisions',
    ...report.decisions,
    ...report.leaves.flatMap(({ number, points }) =>
      points.map((point) => `Leaf ${number} — ${point}`),
    ),
    '### Follow-up',
    ...report.followUp,
    ...report.review.findings.map((finding) => `${report.review.record} — ${finding}`),
    ...(!report.followUp.length && !report.review.findings.length ? ['None recorded.'] : []),
  ].join('\n\n');
}

/** Joins checked receipts to the delivery the leaf runner recorded after the forge merged. */
export function landedReceipts(
  leaves: readonly { number: string; delivery: string }[],
  taken: ReadonlyMap<string, { readonly commits?: readonly string[] | undefined }>,
  checkedReceipt?: (number: string) => PuniCheckedPullRequest | undefined,
) {
  return leaves
    .filter(({ delivery }) => delivery === 'pr')
    .map(({ number }) => {
      const checked = checkedReceipt?.(number);
      const merged = taken.get(number)?.commits?.at(-1);
      if (!checked || !merged)
        throw new PuniReportEvidenceInvalid({
          details: { reason: `missing checked or landed receipt for leaf ${number}` },
        });
      return { ...checked, merged };
    });
}
