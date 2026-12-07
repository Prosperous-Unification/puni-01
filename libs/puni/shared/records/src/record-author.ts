import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';

export const authorLabels = ['machine', 'user', 'harness', 'model', 'effort'] as const;

/** A person works without a model, and a host may name nothing. */
export const unnamedPart = 'none';

const part = '[A-Za-z0-9][A-Za-z0-9._-]*';
const authorPattern = new RegExp(
  `^h_${part}/u_${part}/w_${part}/h_${part}/m_${part}/e_${part}$`,
  'u',
);

export function isAuthor(text: string): boolean {
  return authorPattern.test(text);
}

function partOf(text: string | undefined): string {
  const cleaned = (text ?? '').replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^[^A-Za-z0-9]+/u, '');
  return cleaned === '' ? unnamedPart : cleaned;
}

/** `h_<machine-host>/u_<user>/w_<workflow>/h_<harness>/m_<model>/e_<effort>`. */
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
