import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';

/** What names the machine, its user and the agent in the labels of an env's host. */
export const authorLabels = ['machine', 'user', 'harness', 'model', 'effort'] as const;

/** The text of a part nobody named: a person works without a model, and a host may name nothing. */
export const unnamedPart = 'none';

const part = '[A-Za-z0-9][A-Za-z0-9._-]*';
const authorPattern = new RegExp(
  `^h_${part}/u_${part}/w_${part}/h_${part}/m_${part}/e_${part}$`,
  'u',
);

/** Whether `text` says who filed or changed a plan, as {@link authorOf} does. */
export function isAuthor(text: string): boolean {
  return authorPattern.test(text);
}

/** `text` as one part of an author: every run of other characters one hyphen. */
function partOf(text: string | undefined): string {
  const cleaned = (text ?? '').replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^[^A-Za-z0-9]+/u, '');
  return cleaned === '' ? unnamedPart : cleaned;
}

/**
 * Who a call files or changes a record for:
 * `h_<machine-host>/u_<user>/w_<workflow>/h_<harness>/m_<model>/e_<effort>`. The machine, the user and the
 * agent are the labels of the env's host, the first two the host and actor where it has none, and
 * the workflow is that of the run the call runs for. A part with no name is {@link unnamedPart}.
 */
export function authorOf({ host, actor, run }: PuniServiceCallEnv): string {
  const { labels } = host;
  return [
    `h_${partOf(labels['machine'] ?? host.id)}`,
    `u_${partOf(labels['user'] ?? actor.id)}`,
    `w_${partOf(run?.workflow)}`,
    `h_${partOf(labels['harness'])}`,
    `m_${partOf(labels['model'])}`,
    `e_${partOf(labels['effort'])}`,
  ].join('/');
}
