import { compareBytes } from './byte-order';
import type { PuniCheckoutFiles, PuniProjectSource } from './contract';
import { docTypes, docTypesEpoch, readDocType } from './doc-types';
import { isMarkdown } from './markdown';
import { parseFrontMatter } from './front-matter';
import { repositoryScope } from './ownership';
import { judgeReadWhen } from './read-when';
import { placePage, wikiSections } from './wiki-sections';

/**
 * One input of the map that is missing or invalid, named by its repository path, and what to do
 * about it. `topic` says which check reports it: `read-first` for a project's file to read first,
 * `scope` for its place in the map, `section` for a page outside the wiki root and its sections,
 * `read-when` for the rest.
 */
export interface PuniMapSourceDefect {
  readonly topic: 'read-when' | 'read-first' | 'scope' | 'section';
  readonly path: string;
  readonly message: string;
  readonly remedy: string;
}

/**
 * The directory puni generated the wiki index into before the map was printed: never a page or
 * documentation, and from rules epoch 2 a leftover the `index.leftover` rule reports.
 */
export const generatedIndexDirectory = 'wiki/index';

/** What to do about a `read-when` defect, of a page or a project. */
export const readWhenRemedy =
  'give it a phrase completing "Read this when …": lower-case first letter, one line, no full stop, at most 20 words (a page holds it as front matter with a title)';

/** What to do about a `section` defect: the sections a page may move to. */
export const sectionRemedy = `move the page to wiki/ or to the section its content is: ${wikiSections
  .map(({ directory, purpose }) => `wiki/${directory}/ for ${purpose}`)
  .join('; ')}`;

/** An authored wiki page as the map lists it: its title, its path and its `read-when`. */
export interface PuniMapPage {
  readonly name: string;
  readonly path: string;
  readonly readWhen: string;
}

/**
 * A project as the map lists it: its name, its root directory, its index path (the partition
 * that lists it, as segments), its "Read when" phrase and the repository path of its file to read
 * first.
 */
export interface PuniMapProject {
  readonly name: string;
  readonly root: string;
  readonly index: readonly string[];
  readonly readWhen: string;
  readonly readFirst: string;
}

/** What one {@link PuniProjectSource} read: its projects, and every defect it found. */
export interface PuniMapProjectsReading {
  readonly projects: readonly PuniMapProject[];
  readonly defects: readonly PuniMapSourceDefect[];
}

/** Everything the map is built from, with every defect found while reading it, sorted by path. */
export interface PuniMapSources {
  readonly pages: readonly PuniMapPage[];
  readonly projects: readonly PuniMapProject[];
  readonly defects: readonly PuniMapSourceDefect[];
}

type PageReading = { readonly page: PuniMapPage } | { readonly defect: PuniMapSourceDefect };

function defectOf(path: string, message: string): PageReading {
  return { defect: { topic: 'read-when', path, message, remedy: readWhenRemedy } };
}

/**
 * The `title` and `read-when` of an authored page, from front matter that opens the file between
 * two `---` lines and holds one `key: value` per line. A page outside the wiki root and its
 * {@link wikiSections} is a `section` defect, whatever its front matter.
 */
function readPage(path: string, text: string): PageReading {
  const place = placePage(path);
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

/**
 * The visible authored pages of `files` at the rules epoch `epoch`, each with its text. Before
 * {@link docTypesEpoch}, every `.md` file under `wiki/` outside {@link generatedIndexDirectory};
 * from it, every Markdown file declaring the type `wiki-page` where that type lives, so a page
 * declared elsewhere, or not declared, is the `docs.type` rule's alone.
 */
function listPages(
  files: PuniCheckoutFiles,
  epoch: number,
): { readonly path: string; readonly text: string }[] {
  const visible = files.listVisible(repositoryScope);
  if (epoch < docTypesEpoch) {
    return visible
      .filter((path) => path.startsWith('wiki/') && path.endsWith('.md'))
      .filter((path) => !path.startsWith(`${generatedIndexDirectory}/`))
      .map((path) => ({ path, text: files.readText(path) }));
  }
  return visible.filter(isMarkdown).flatMap((path) => {
    const text = files.readText(path);
    const declared = readDocType(text);
    const isPage =
      declared.kind === 'declared' &&
      declared.type === 'wiki-page' &&
      docTypes['wiki-page'].isPlaced(path, 'system-state');
    return isPage ? [{ path, text }] : [];
  });
}

/**
 * The map sources of `files`, pinned at the rules epoch `epoch`: every authored page (see
 * {@link listPages}), and the projects every one of `projectSources` reads at that epoch, in
 * their order. A defect is no failure; each is returned, sorted by path.
 */
export function readMapSources(
  files: PuniCheckoutFiles,
  projectSources: readonly PuniProjectSource[],
  epoch: number,
): PuniMapSources {
  const readings = listPages(files, epoch).map(({ path, text }) => readPage(path, text));
  const projects = projectSources.map((source) => source.readProjects(files, epoch));
  return {
    pages: readings.flatMap((reading) => ('page' in reading ? [reading.page] : [])),
    projects: projects.flatMap((reading) => reading.projects),
    defects: [
      ...readings.flatMap((reading) => ('defect' in reading ? [reading.defect] : [])),
      ...projects.flatMap((reading) => reading.defects),
    ].sort((left, right) => compareBytes(left.path, right.path)),
  };
}
