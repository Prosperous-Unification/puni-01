import type { PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import {
  type PuniRuleBreach,
  reachesReference,
  type PuniRepositoryRule,
  type PuniRuleReading,
} from '../finding';
import {
  type PuniLinkTarget,
  listAnchors,
  listLinkTargets,
  listReadAnchors,
  listReadLinkTargets,
  resolveTarget,
} from '../links';

interface LinkReading {
  readonly links: (text: string) => PuniLinkTarget[];
  readonly anchors: (text: string) => ReadonlySet<string>;
}

const readEarlier: LinkReading = { links: listLinkTargets, anchors: listAnchors };
const readShared: LinkReading = { links: listReadLinkTargets, anchors: listReadAnchors };

const remedy = 'point the link at a path that exists, or remove it';

export function findMissingAnchor(
  files: PuniCheckoutFiles,
  path: string,
  fragment: string | undefined,
  readAnchors: (text: string) => ReadonlySet<string> = listAnchors,
): string | undefined {
  if (fragment === undefined || fragment === '' || !path.endsWith('.md')) return undefined;
  if (files.describe(path) !== 'file') return undefined;
  const anchors = readAnchors(files.readText(path));
  return anchors.has(fragment) ? undefined : `${path} has no heading with the anchor #${fragment}`;
}

function judgeLinks(
  files: PuniCheckoutFiles,
  path: string,
  keep: (resolved: string) => boolean,
  read: LinkReading,
): PuniRuleBreach[] {
  return read.links(files.readText(path)).flatMap(({ target, fragment }): PuniRuleBreach[] => {
    const resolved = target === '' ? path : resolveTarget(path, target);
    if (resolved === undefined || !keep(resolved)) return [];
    if (!files.isShown(resolved)) return [{ path, message: `links to missing ${target}` }];
    const missing = findMissingAnchor(files, resolved, fragment, read.anchors);
    const anchor = `#${fragment ?? ''}`;
    return missing === undefined
      ? []
      : [
          {
            path,
            message: `links to ${target}${anchor}, but ${missing}`,
            remedy: `point the link at a heading of ${resolved}, or drop the ${anchor}`,
          },
        ];
  });
}

function judgeScopeLinks(
  { files, scope, references }: PuniRuleReading,
  read: LinkReading,
): PuniRuleBreach[] {
  return files
    .listVisible(scope)
    .filter((path) => path.endsWith('.md'))
    .flatMap((path) =>
      judgeLinks(files, path, (resolved) => reachesReference(references, path, resolved), read),
    );
}

export const resolveLinks: PuniRepositoryRule = {
  id: 'links.resolve',
  since: 1,
  until: 3,
  remedy,
  judge: (reading) => judgeScopeLinks(reading, readEarlier),
};

export const resolveReadLinks: PuniRepositoryRule = {
  id: 'links.resolve',
  since: 3,
  remedy,
  judge: (reading) => judgeScopeLinks(reading, readShared),
};

export const resolveAgentsLinks: PuniRepositoryRule = {
  id: 'links.resolve',
  since: 1,
  remedy,
  judge: ({ files }) =>
    files.exists('AGENTS.md') ? judgeLinks(files, 'AGENTS.md', () => true, readEarlier) : [],
};
