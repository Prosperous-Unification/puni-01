import { type PuniWorkflowPoint, rankPoints } from './point';

/** `text` on one line. */
const line = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

function resolutionOf(point: PuniWorkflowPoint): string {
  const { resolution } = point;
  if (resolution === undefined) {
    return point.reopened === undefined ? 'open' : `open again: ${line(point.reopened)}`;
  }
  const option = point.options.find(({ id }) => id === resolution.option);
  const what = {
    chosen: `chosen: ${line(option?.text ?? '')}`,
    other: `answered: ${line(resolution.text ?? '')}`,
    dismissed: 'dismissed',
    deferred: 'deferred',
    noted: 'noted',
  }[resolution.outcome];
  const round = resolution.round === undefined ? '' : ` in ${resolution.round}`;
  return `${what} (${resolution.by}${round}: ${line(resolution.reason)})`;
}

/**
 * `points` as Markdown, the most important first: each with the status and the round it was added
 * in where it keeps them, its evidence, options, recommendation, resolution and verification.
 */
export function formatPoints(points: readonly PuniWorkflowPoint[]): string {
  if (points.length === 0) return 'No points.';
  return rankPoints(points)
    .map((point) =>
      [
        `### ${point.id} ${line(point.title)}`,
        `- Kind: ${point.kind}${point.impact === undefined ? '' : `; impact ${String(point.impact)}`}`,
        ...(point.status === undefined ? [] : [`- Status: ${point.status}`]),
        ...(point.addedIn === undefined ? [] : [`- Added in: ${point.addedIn}`]),
        ...point.evidence.map((evidence) => `- Evidence: ${line(evidence)}`),
        ...(point.rationale === undefined ? [] : [`- Why it matters: ${line(point.rationale)}`]),
        ...point.options.map(
          (option) =>
            `- Option ${option.id}: ${line(option.text)} ${line(option.consequences)}${
              option.id === point.recommended
                ? ` (recommended, confidence ${(point.confidence ?? 0).toFixed(2)})`
                : ''
            }`,
        ),
        `- Resolution: ${resolutionOf(point)}`,
        ...(point.verification === undefined
          ? []
          : [
              `- Verified: ${point.verification.holds ? 'yes' : 'no'}; ${line(point.verification.evidence)}`,
            ]),
      ].join('\n'),
    )
    .join('\n\n');
}
