import { compareBytes } from './byte-order';
import type { PuniCheckoutFiles, PuniProjectSource } from './contract';
import { docTypes, docTypesRulesVersion, readDocType } from './doc-types';
import { isMarkdown } from './markdown';
import { parseFrontMatter } from './front-matter';
import { repositoryScope } from './ownership';
import { judgeReadWhen } from './read-when';
import { pageSectionOf, wikiSections } from './wiki-sections';

export interface PuniMapSourceDefect {
  readonly topic: 'read-when' | 'read-first' | 'scope' | 'section';
  readonly path: string;
  readonly message: string;
  readonly remedy: string;
}

/** From rules version 2 a leftover the `index.leftover` rule reports; never a page or documentation. */
export const generatedIndexDirectory = 'wiki/index';

export const readWhenRemedy =
  'give it a phrase completing "Read this when …": lower-case first letter, one line, no full stop, at most 20 words (a page holds it as front matter with a title)';

export const sectionRemedy = `move the page to wiki/ or to the section its content is: ${wikiSections
  .map(({ directory, purpose }) => `wiki/${directory}/ for ${purpose}`)
  .join('; ')}`;

export interface PuniMapPage {
  readonly name: string;
  readonly path: string;
  readonly readWhen: string;
}

export interface PuniMapProject {
  readonly name: string;
  readonly root: string;
  readonly index: readonly string[];
  readonly readWhen: string;
  readonly readFirst: string;
}

export interface PuniMapProjectsReading {
  readonly projects: readonly PuniMapProject[];
  readonly defects: readonly PuniMapSourceDefect[];
}

export interface PuniMapSources {
  readonly pages: readonly PuniMapPage[];
  readonly projects: readonly PuniMapProject[];
  readonly defects: readonly PuniMapSourceDefect[];
}

type PageReading = { readonly page: PuniMapPage } | { readonly defect: PuniMapSourceDefect };

function defectOf(path: string, message: string): PageReading {
  return { defect: { topic: 'read-when', path, message, remedy: readWhenRemedy } };
}

function readPage(path: string, text: string): PageReading {
  const place = pageSectionOf(path);
  if (place.kind === 'unplaced') {
    const sections = wikiSections.map(({ directory }) => `wiki/${directory}/`).join(', ');
    const message = `lies in wiki/${place.directory}/, which is not wiki/ or a section (${sections})`;
    return { defect: { topic: 'section', path, message, remedy: sectionRemedy } };
  }
  const frontMatter = parseFrontMatter(text);
  if ('problem' in frontMatter) {
    return defectOf(
      path,
      frontMatter.problem === 'absent'
        ? 'does not begin with front matter'
        : `has a malformed front matter line: ${frontMatter.line}`,
    );
  }
  const fields = new Map(frontMatter.fields.map((field) => [field.key, field.value]));
  const title = fields.get('title');
  if (title === undefined || title === '') return defectOf(path, 'has no title');
  const readWhen = fields.get('read-when');
  if (readWhen === undefined || readWhen === '') {
    return defectOf(path, 'has no read-when');
  }
  const problem = judgeReadWhen(readWhen);
  if (problem !== undefined) return defectOf(path, `read-when ${problem}`);
  return { page: { name: title, path, readWhen } };
}

/** Before `docTypesRulesVersion`, every `.md` under `wiki/` outside the generated index; from it, every wiki document where its declared type lives. */
function listPages(
  files: PuniCheckoutFiles,
  rulesVersion: number,
): { readonly path: string; readonly text: string }[] {
  const visible = files.listVisible(repositoryScope);
  if (rulesVersion < docTypesRulesVersion) {
    return visible
      .filter((path) => path.startsWith('wiki/') && path.endsWith('.md'))
      .filter((path) => !path.startsWith(`${generatedIndexDirectory}/`))
      .map((path) => ({ path, text: files.readText(path) }));
  }
  return visible.filter(isMarkdown).flatMap((path) => {
    const text = files.readText(path);
    const declared = readDocType(text, rulesVersion);
    const isPage =
      declared.kind === 'declared' &&
      (declared.type === 'wiki-page' || declared.type === 'wiki-glossary') &&
      docTypes[declared.type].isPlaced(path, 'system-state');
    return isPage ? [{ path, text }] : [];
  });
}

export function readMapSources(
  files: PuniCheckoutFiles,
  projectSources: readonly PuniProjectSource[],
  rulesVersion: number,
): PuniMapSources {
  const readings = listPages(files, rulesVersion).map(({ path, text }) => readPage(path, text));
  const projects = projectSources.map((source) => source.readProjects(files, rulesVersion));
  return {
    pages: readings.flatMap((reading) => ('page' in reading ? [reading.page] : [])),
    projects: projects.flatMap((reading) => reading.projects),
    defects: [
      ...readings.flatMap((reading) => ('defect' in reading ? [reading.defect] : [])),
      ...projects.flatMap((reading) => reading.defects),
    ].sort((left, right) => compareBytes(left.path, right.path)),
  };
}
