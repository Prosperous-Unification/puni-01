import { inspectionReplies } from '@puni-monorepo/shared-inspection';
import type { InspectionDocument } from '@puni-monorepo/shared-records';

type Source = (typeof inspectionReplies.ask.infer)['facts'][number]['sources'][number];

/** What the facts of an `ask` cite. */
export function citedBy(reply: unknown): readonly Source[] {
  return inspectionReplies.ask.allows(reply) ? reply.facts.flatMap(({ sources }) => sources) : [];
}

/** Whether `text` names `path`, not as a part of another. */
function names(text: string, path: string): boolean {
  const literal = path.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\w.-])${literal}(?![\\w-]|[./]\\w)`, 'u').test(text);
}

/**
 * The records among `sources` that `document` may not rest on: a repository lets a record be read only
 * where the task names it, so those its goal names by path, those it replaces and the plans it is to
 * reconcile are all.
 */
export function uncitable(
  { goal, reconciles, supersedes }: Pick<InspectionDocument, 'goal' | 'reconciles' | 'supersedes'>,
  sources: readonly Source[],
): readonly string[] {
  const given = new Set([...reconciles, ...supersedes].map(({ path }) => path));
  return sources
    .filter(({ kind, at }) => kind === 'record' && !given.has(at) && !names(goal, at))
    .map(({ at }) => at);
}
