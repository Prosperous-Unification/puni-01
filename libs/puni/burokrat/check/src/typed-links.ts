import type { PuniMarkdownLink } from '@puni-monorepo/shared-checkout';
import type { PuniRuleReading } from './finding';
import { resolveTarget } from './links';

const placeFragment = /^(?:L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:~:.*)$/u;

export interface PuniTypedLink {
  readonly resolved: string;
  readonly fragment: string;
  readonly written: string;
}

export function splitDestination(destination: string): {
  readonly target: string;
  readonly fragment: string | undefined;
} {
  const hash = destination.indexOf('#');
  const beforeHash = hash === -1 ? destination : destination.slice(0, hash);
  return {
    target: beforeHash.split('?')[0] ?? '',
    fragment: hash === -1 ? undefined : destination.slice(hash + 1),
  };
}

export function readTypedLink(
  { files, sources, registry }: PuniRuleReading,
  path: string,
  link: PuniMarkdownLink,
): PuniTypedLink | undefined {
  const { target, fragment } = splitDestination(link.destination);
  if (target === '' || fragment === undefined || fragment === '') return undefined;
  if (placeFragment.test(fragment)) return undefined;
  const resolved = resolveTarget(path, target);
  if (resolved === undefined) return undefined;
  if (files.describe(resolved) !== 'file' || !files.isShown(resolved)) return undefined;
  if (sources.readerOf(resolved, registry.rulesVersion) === undefined) return undefined;
  return { resolved, fragment, written: `${target}#${fragment}` };
}
