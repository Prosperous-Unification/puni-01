import { compareBytes } from './byte-order';
import type { PuniCheckoutFiles } from './contract';
import { isRecord, parseJson } from './json';
import type { PuniMapPage, PuniMapProject } from './map-sources';
import { judgeReadWhen } from './read-when';
import { pageSectionOf, type PuniWikiSection, wikiSections } from './wiki-sections';
import { countWords } from './word-count';
import { PuniMapInconsistent } from './failures';

export const indexWordBudget = 400;

export interface PuniMapContent {
  readonly pages: readonly PuniMapPage[];
  readonly projects: readonly PuniMapProject[];
  readonly purposes: ReadonlyMap<string, string>;
  readonly invocation: string;
}

/** Sections and partitions share the one argument, so no partition may be named as a section directory. */
export type PuniMapLevel =
  | { readonly kind: 'root' }
  | { readonly kind: 'section'; readonly section: PuniWikiSection }
  | { readonly kind: 'partition'; readonly path: string };

export type PuniMapLineKind = 'pages' | 'sections' | 'partitions' | 'projects' | 'children';

export interface PuniRenderedMapLevel {
  readonly level: PuniMapLevel;
  readonly text: string;
  readonly words: number;
  readonly largest: PuniMapLineKind | undefined;
}

export function readPuniCommandWords(files: PuniCheckoutFiles): string {
  if (!files.exists('package.json')) return 'puni';
  const read = parseJson(files.readText('package.json'));
  const scripts = 'value' in read && isRecord(read.value) ? read.value['scripts'] : undefined;
  return isRecord(scripts) && typeof scripts['puni'] === 'string' ? 'bun run puni' : 'puni';
}

export function formatMapCommand(invocation: string, argument?: string): string {
  const command = `${invocation} burokrat wiki map`;
  return argument === undefined ? command : `${command} ${argument}`;
}

export function projectPlaceOf(project: PuniMapProject): string {
  return project.index.join('/');
}

/** A partition comes right before its subtree: `a`, `a/b`, `a/b/d`, `a/b-c`, `a-b`. */
export function comparePartitions(left: string, right: string): number {
  const lefts = left.split('/');
  const rights = right.split('/');
  for (let at = 0; at < Math.min(lefts.length, rights.length); at += 1) {
    const order = compareBytes(lefts[at] ?? '', rights[at] ?? '');
    if (order !== 0) return order;
  }
  return lefts.length - rights.length;
}

export function listPartitions(projects: readonly PuniMapProject[]): string[] {
  const partitions = new Set<string>();
  for (const project of projects) {
    for (const [index] of project.index.entries()) {
      partitions.add(project.index.slice(0, index + 1).join('/'));
    }
  }
  return [...partitions].sort(comparePartitions);
}

export function listSections(pages: readonly PuniMapPage[]): PuniWikiSection[] {
  return wikiSections.filter((section) => pages.some((page) => sectionOf(page) === section));
}

export interface PuniMapPurposeProblem {
  readonly partition: string;
  readonly message: string;
  readonly remedy: string;
}

/** With `projectsComplete` false (the sources had defects), a purpose for an unplaced partition is not refused. */
export function judgePurposes(
  projects: readonly PuniMapProject[],
  purposes: ReadonlyMap<string, string>,
  projectsComplete = true,
): PuniMapPurposeProblem[] {
  const shown = listPartitions(projects);
  const problems: PuniMapPurposeProblem[] = [];
  for (const partition of shown) {
    if (!purposes.has(partition)) {
      problems.push({
        partition,
        message: `this-repo-partition-read-when has no purpose for partition ${partition}, which the map shows`,
        remedy: `add "${partition}": "<the task an agent comes to ${partition} for>" to this-repo-partition-read-when of puni.json`,
      });
    }
    const section = wikiSections.find(({ directory }) => directory === partition);
    if (section !== undefined) {
      problems.push({
        partition,
        message: `partition ${partition} has the name of the wiki section wiki/${partition}/, which \`wiki map ${partition}\` prints`,
        remedy: `place the projects of ${partition} in a partition of another name`,
      });
    }
  }
  for (const [partition, purpose] of purposes) {
    if (projectsComplete && !shown.includes(partition)) {
      problems.push({
        partition,
        message: `this-repo-partition-read-when gives a purpose for partition ${partition}, where no project is placed`,
        remedy: `remove "${partition}" from this-repo-partition-read-when of puni.json, or place a project there`,
      });
    }
    const problem = judgeReadWhen(purpose);
    if (problem !== undefined) {
      problems.push({
        partition,
        message: `this-repo-partition-read-when.${partition} ${problem}`,
        remedy: `make the purpose of ${partition} a phrase completing "Read this when …": lower-case first letter, one line, no full stop, at most 20 words`,
      });
    }
  }
  return problems.sort((left, right) => comparePartitions(left.partition, right.partition));
}

function describe(purpose: string): string {
  return `${purpose.charAt(0).toUpperCase()}${purpose.slice(1)}.`;
}

function sectionOf(page: PuniMapPage): PuniWikiSection | undefined {
  const place = pageSectionOf(page.path);
  if (place.kind === 'unplaced') {
    throw new PuniMapInconsistent({
      details: { reason: `${page.path} lies in no section; readMapSources reports it as a defect` },
    });
  }
  return place.kind === 'section' ? place.section : undefined;
}

interface Block {
  readonly kind: PuniMapLineKind | undefined;
  readonly lines: readonly string[];
}

function listReadWhen(entries: readonly { name: string; path: string; readWhen: string }[]) {
  return entries
    .map((entry) => `- ${entry.readWhen}: [${entry.name}](${entry.path})`)
    .sort(compareBytes);
}

function plain(...lines: string[]): Block {
  return { kind: undefined, lines };
}

function section(heading: string, kind: PuniMapLineKind, lines: readonly string[]): Block[] {
  return lines.length === 0 ? [] : [plain(heading, ''), { kind, lines }, plain('')];
}

function print(level: PuniMapLevel, blocks: readonly Block[]): PuniRenderedMapLevel {
  const text = blocks.flatMap(({ lines }) => lines).join('\n');
  const byKind = new Map<PuniMapLineKind, number>();
  for (const { kind, lines } of blocks) {
    if (kind === undefined) continue;
    byKind.set(kind, (byKind.get(kind) ?? 0) + countWords(lines.join('\n')));
  }
  let largest: PuniMapLineKind | undefined;
  for (const [kind, words] of byKind) {
    if (largest === undefined || words > (byKind.get(largest) ?? 0)) largest = kind;
  }
  return { level, text, words: countWords(text), largest };
}

function purposeOf(content: PuniMapContent, partition: string): string {
  const purpose = content.purposes.get(partition);
  if (purpose === undefined) {
    throw new PuniMapInconsistent({
      details: { reason: `partition ${partition} has no purpose; judgePurposes reports it` },
    });
  }
  return purpose;
}

function listPartitionLines(content: PuniMapContent, partitions: readonly string[]): string[] {
  return partitions.map(
    (partition) =>
      `- ${purposeOf(content, partition)}: \`${formatMapCommand(content.invocation, partition)}\``,
  );
}

function listProjectLines(content: PuniMapContent, partition: string): string[] {
  return listReadWhen(
    content.projects
      .filter((project) => projectPlaceOf(project) === partition)
      .map(({ name, readFirst, readWhen }) => ({ name, path: readFirst, readWhen })),
  );
}

function listPageLines(content: PuniMapContent, within: PuniWikiSection | undefined): string[] {
  return listReadWhen(content.pages.filter((page) => sectionOf(page) === within));
}

function listChildren(content: PuniMapContent, parent: string | undefined): string[] {
  return listPartitions(content.projects).filter((partition) => {
    const cut = partition.lastIndexOf('/');
    return cut === -1 ? parent === undefined : partition.slice(0, cut) === parent;
  });
}

export function renderRootMap(content: PuniMapContent): PuniRenderedMapLevel {
  const level: PuniMapLevel = { kind: 'root' };
  const sections = listSections(content.pages);
  const rootPages = listPageLines(content, undefined);
  const partitions = section(
    '## Partitions',
    'partitions',
    listPartitionLines(content, listChildren(content, undefined)),
  );
  const pagesHeading =
    rootPages.length === 0 && sections.length === 0 ? [] : [plain('## Read when', '')];
  const rootBlock =
    rootPages.length === 0 ? [] : [{ kind: 'pages' as const, lines: rootPages }, plain('')];
  const expanded = print(level, [
    plain('# Wiki map', ''),
    ...pagesHeading,
    ...rootBlock,
    ...sections.flatMap((within) => [
      plain(`### ${within.heading}`, '', describe(within.purpose), ''),
      { kind: 'pages' as const, lines: listPageLines(content, within) },
      plain(''),
    ]),
    ...partitions,
  ]);
  if (expanded.words <= indexWordBudget) return expanded;
  return print(level, [
    plain('# Wiki map', ''),
    ...section('## Read when', 'pages', rootPages),
    ...section(
      '## Sections',
      'sections',
      sections.map(
        (within) =>
          `- ${within.purpose}: \`${formatMapCommand(content.invocation, within.directory)}\``,
      ),
    ),
    ...partitions,
  ]);
}

export function renderSectionMap(
  content: PuniMapContent,
  within: PuniWikiSection,
): PuniRenderedMapLevel {
  return print({ kind: 'section', section: within }, [
    plain(`# Wiki map: ${within.directory}`, '', describe(within.purpose), ''),
    ...section('## Read when', 'pages', listPageLines(content, within)),
  ]);
}

export function renderPartitionMap(
  content: PuniMapContent,
  partition: string,
): PuniRenderedMapLevel {
  if (!listPartitions(content.projects).includes(partition)) {
    throw new PuniMapInconsistent({
      details: { reason: `the map shows no partition ${partition}` },
    });
  }
  const level: PuniMapLevel = { kind: 'partition', path: partition };
  const head = [
    plain(`# Wiki map: ${partition}`, '', `Read this when ${purposeOf(content, partition)}.`, ''),
    ...section('## Read when', 'projects', listProjectLines(content, partition)),
  ];
  const subtree = listPartitions(content.projects).filter((below) =>
    below.startsWith(`${partition}/`),
  );
  const whole = print(level, [
    ...head,
    ...subtree.flatMap((below) => {
      const lines = listProjectLines(content, below);
      return [
        plain(`## ${below}`, '', `Read this when ${purposeOf(content, below)}.`, ''),
        ...(lines.length === 0 ? [] : [{ kind: 'projects' as const, lines }, plain('')]),
      ];
    }),
  ]);
  if (whole.words <= indexWordBudget) return whole;
  return print(level, [
    ...head,
    ...section(
      '## Partitions',
      'children',
      listPartitionLines(content, listChildren(content, partition)),
    ),
  ]);
}

export function renderMapLevels(content: PuniMapContent): PuniRenderedMapLevel[] {
  return [
    renderRootMap(content),
    ...listSections(content.pages).map((within) => renderSectionMap(content, within)),
    ...listPartitions(content.projects).map((partition) => renderPartitionMap(content, partition)),
  ];
}
