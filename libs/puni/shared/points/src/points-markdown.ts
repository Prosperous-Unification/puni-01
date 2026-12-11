import { percentText } from './percent';
import { type PuniWorkflowPoint, rankedPoints } from './point';
import { proofText, rankedProvenPoints } from './proof';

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

// A point that carries a proof, as only a code review's bugs do, shows its proofText on a Proof line.
function pointText(point: PuniWorkflowPoint): string {
  const { proof } = point;
  return [
    `### ${point.id} ${line(point.title)}`,
    `- Kind: ${point.kind}${point.impact === undefined ? '' : `; impact ${percentText(point.impact)}`}`,
    ...(proof === undefined ? [] : [`- Proof: ${line(proofText({ proof }))}`]),
    ...(point.status === undefined ? [] : [`- Status: ${point.status}`]),
    ...(point.addedIn === undefined ? [] : [`- Added in: ${point.addedIn}`]),
    ...point.evidence.map((evidence) => `- Evidence: ${line(evidence)}`),
    ...(point.rationale === undefined ? [] : [`- Why it matters: ${line(point.rationale)}`]),
    ...point.options.map(
      (option) =>
        `- Option ${option.id}: ${line(option.text)} ${line(option.consequences)}${
          option.id === point.recommended
            ? ` (recommended, confidence ${percentText(point.confidence ?? 0)})`
            : ''
        }`,
    ),
    `- Resolution: ${resolutionOf(point)}`,
    ...(point.verification === undefined
      ? []
      : [
          `- Verified: ${point.verification.holds ? 'yes' : 'no'}; ${line(point.verification.evidence)}`,
        ]),
  ].join('\n');
}

export function formatPoints(points: readonly PuniWorkflowPoint[]): string {
  if (points.length === 0) return 'No points.';
  return rankedPoints(points)
    .map((point) => pointText(point))
    .join('\n\n');
}

/** {@link formatPoints}, ranked by {@link rankedProvenPoints} as a filed code review ranks its findings. */
export function formatProvenPoints(points: readonly PuniWorkflowPoint[]): string {
  if (points.length === 0) return 'No points.';
  return rankedProvenPoints(points)
    .map((point) => pointText(point))
    .join('\n\n');
}
