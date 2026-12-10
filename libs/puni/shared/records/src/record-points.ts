import {
  percentSchema,
  pointProofSchema,
  type PuniWorkflowPoint,
  recordedPointScoreProblem,
  statusOf,
  withStatuses,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import type { PuniDeepReadonly } from './document-parts';
import { PuniRecordBodyRefused } from './failures';
import { percentages, pointOf } from './point-schema';
import { beforeTrailingRecordFence, readRecordFence } from './record-data';

const version = 'puni.points/1';
const fence = 'puni-points';

const recordPointsSchema = type({
  '+': 'reject',
  schema: type.unit(version),
  points: pointOf(percentages)
    .merge({ other: percentSchema, 'proof?': pointProofSchema.or('undefined') })
    .array(),
});

type Document = PuniDeepReadonly<typeof recordPointsSchema.infer>;

function decodeRecordPoints(value: unknown): { document: Document } | { problem: string } {
  const document = recordPointsSchema(value);
  if (document instanceof type.errors) {
    return { problem: `has an invalid ${fence} block: ${document.summary}` };
  }
  const seen = new Set<string>();
  for (const point of document.points) {
    if (seen.has(point.id)) return { problem: `the ${fence} block repeats point ${point.id}` };
    seen.add(point.id);
    const problem = recordedPointScoreProblem(point);
    if (problem !== undefined) return { problem };
    const status = statusOf(point, undefined);
    if (point.status !== status) {
      return {
        problem: `the status of ${point.id} is ${point.status}, but the point is ${status}`,
      };
    }
  }
  return { document };
}

/** An explicit empty points block means the record has no points for the owner. */
export function readRecordPoints(body: string) {
  return readRecordFence(body, fence, 'optional', decodeRecordPoints);
}

/**
 * The shared block as a record files it, with each point's status, complete score and any proof,
 * whose shape {@link pointProofSchema} holds.
 */
export function formatRecordPoints(points: readonly PuniWorkflowPoint[]): string {
  const held = decodeRecordPoints({ schema: version, points: withStatuses(points, undefined) });
  if ('problem' in held) throw new PuniRecordBodyRefused({ details: { problem: held.problem } });
  return ['```json ' + fence, JSON.stringify(held.document, null, 2), '```'].join('\n');
}

/** A tightly formatted review may append the shared points fence after its Markdown body. */
export function beforeRecordPoints(body: string): string {
  const held = readRecordPoints(body);
  if (held.kind === 'invalid') {
    throw new PuniRecordBodyRefused({ details: { problem: held.problems.join('; ') } });
  }
  return held.kind === 'none' ? body : beforeTrailingRecordFence(body, fence);
}
