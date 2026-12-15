import { posix } from 'node:path';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { configuredCredential } from '@puni-monorepo/shared-failures';
import { leakIn, type PuniRecordLeak } from '@puni-monorepo/shared-points';
import { isMockupFilePath } from '@puni-monorepo/shared-records';
import { type } from 'arktype';

/**
 * A round of the mockup step: the canvas's own files, each named by its path below the canvas's
 * `project/`, and the pretend sessions under `sessions/`; `canvas` names the published version and
 * `kit` the installed system's version, which is not copied; `changed` says what this round changed.
 */
export const mockupReplySchema = type({
  '+': 'reject',
  files: type({ '+': 'reject', name: 'string > 0', text: 'string' }).array(),
  'canvas?': {
    '+': 'reject',
    artifact: 'string > 0',
    version: 'string > 0',
    'kit?': 'string > 0',
  },
  'changed?': 'string > 0',
});

export type PuniMockup = typeof mockupReplySchema.infer;

/** The folder the installed kit has on a canvas: named by `canvas.kit`, never filed. */
const kitFolder = 'ds/';

/** The canvas runtime, which loads React 18 unless `react19.js` came first. */
const canvasRuntime = 'support.js';

const react19 = 'react19.js';

/** The ends the records rule `secrets.plaintext` reads as configuration. */
const configurationEnds = ['.yml', '.yaml', '.env', '.toml', '.json', '.ini'];

/** Any digest will do: `isMockupFilePath` judges the segments that follow it. */
const anyDigest = '0'.repeat(64);

const isArtboard = (name: string): boolean => name.endsWith('.dc.html');

const isCanvasFile = (name: string): boolean => name === 'canvas.json' || isArtboard(name);

/** What a leak is, never what it found. */
function leakText({ code, problem }: PuniRecordLeak): string {
  return code === 'host-path'
    ? 'names a path of this host; name a file by its path in its repository'
    : problem.replace(/^it /u, '');
}

function nameProblem(name: string, place: number, roots: readonly string[]): string | undefined {
  const leak = leakIn({ name }, roots);
  if (leak !== undefined) return `the name of file ${String(place)} ${leakText(leak)}`;
  if (!isMockupFilePath(`dash/mockups/${anyDigest}/${name}`)) {
    return `file ${String(place)} is named ${name}, not a relative path of plain segments`;
  }
  if (name.startsWith(kitFolder)) {
    return `${name} is a file of the installed kit, which canvas.kit names and nothing copies`;
  }
  return isCanvasFile(name) || name.startsWith('sessions/')
    ? undefined
    : `${name} is not canvas.json, an artboard NAME.dc.html or a pretend session under sessions/`;
}

function lineProblem(name: string, text: string, roots: readonly string[]): string | undefined {
  const configuration = configurationEnds.some((end) => name.endsWith(end));
  for (const [index, line] of text.split('\n').entries()) {
    const leak = leakIn({ line }, roots);
    const found =
      leak === undefined
        ? configuration && configuredCredential.pattern.test(line)
          ? `holds what looks like ${configuredCredential.name}`
          : undefined
        : leakText(leak);
    if (found !== undefined) return `${name} line ${String(index + 1)} ${found}`;
  }
  return undefined;
}

interface Reference {
  readonly tag: string;
  readonly path: string | undefined;
  readonly line: number;
}

/** `path` is below `project/`, or none where the reference leaves the canvas or climbs out of it. */
function referencesOf(name: string, text: string): readonly Reference[] {
  const pattern = /<(a|script|link)\b[^>]*?\s(?:href|src)\s*=\s*(["'])(.*?)\2/giu;
  return [...text.matchAll(pattern)].flatMap(({ index, 1: tag = '', 3: target = '' }) => {
    const bare = target.split(/[?#]/u)[0] ?? '';
    if (bare === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target)) return [];
    const path = posix.normalize(posix.join(posix.dirname(name), bare));
    const climbs = path === '..' || path.startsWith('../') || bare.startsWith('/');
    const line = text.slice(0, index).split('\n').length;
    return [{ tag: tag.toLowerCase(), path: climbs ? undefined : path, line }];
  });
}

/** What an artboard loads and links to, and whether it loads from the installed kit. */
function artboardProblem(
  name: string,
  text: string,
  names: ReadonlySet<string>,
): { readonly problem?: string; readonly loadsKit: boolean } {
  let loadsKit = false;
  let reactAt: number | undefined;
  for (const { tag, path, line } of referencesOf(name, text)) {
    const where = `${name} line ${String(line)}`;
    const underKit = path?.startsWith(kitFolder) === true;
    loadsKit ||= underKit;
    if (tag === 'a') {
      if (path === undefined || !names.has(path)) {
        return { problem: `${where} links to a screen that is not among the files`, loadsKit };
      }
      continue;
    }
    const base = path === undefined ? undefined : posix.basename(path);
    if (tag === 'script' && base === react19) reactAt ??= line;
    if (tag === 'script' && base === canvasRuntime && reactAt === undefined) {
      const problem = `${where} loads the canvas runtime before ${react19}; load ${react19} first, so the canvas runs React 19`;
      return { problem, loadsKit };
    }
    if (path === undefined || !(underKit || base === canvasRuntime || names.has(path))) {
      return { problem: `${where} loads a file that is not among the files`, loadsKit };
    }
  }
  return { loadsKit };
}

function shownMissing(
  shows: readonly { readonly kind: 'screen' | 'command' }[],
  names: readonly string[],
): string | undefined {
  const isNamed = (kind: 'screen' | 'command') => shows.some((shown) => shown.kind === kind);
  if (isNamed('screen') && !names.some(isArtboard)) {
    return 'follow named screens to show, and the round holds no artboard NAME.dc.html';
  }
  return isNamed('command') && !names.some((name) => name.startsWith('sessions/'))
    ? 'follow named commands to show, and the round holds no pretend session under sessions/'
    : undefined;
}

/**
 * Why a round of the mockup step cannot be shown, as it could not be filed: a name or line that
 * holds a credential, an address or a path of this host (a configuration file also by the rule
 * `secrets.plaintext` of the records), named by file and line and never quoted, a name by its place
 * in the reply; a file that is not the canvas's own or a pretend session, or is named twice; canvas
 * files without the canvas's artifact and version, or artboards loading the installed kit from
 * `ds/` while `canvas.kit` names no version; an artboard loading `support.js` before `react19.js`,
 * or a file that is not there; a link that leads to no screen among the files; where `shows` is
 * given, no artboard for the screens or no session for the commands it names. Undefined when none.
 */
export function mockupProblem(
  mockup: PuniMockup,
  roots: readonly string[],
  shows: readonly { readonly kind: 'screen' | 'command' }[] = [],
): string | undefined {
  const { files, canvas } = mockup;
  if (files.length === 0) return 'a mockup shows at least one file';
  const names = new Set<string>();
  for (const [index, { name }] of files.entries()) {
    const problem = nameProblem(name, index + 1, roots);
    if (problem !== undefined) return problem;
    if (names.has(name)) return `${name} is named twice`;
    names.add(name);
  }
  const missing = shownMissing(shows, [...names]);
  if (missing !== undefined) return missing;
  for (const { name, text } of files) {
    const problem = lineProblem(name, text, roots);
    if (problem !== undefined) return problem;
  }
  if (canvas === undefined && files.some(({ name }) => isCanvasFile(name))) {
    return 'canvas.json and the artboards come with canvas: the artifact and the version published';
  }
  let loadsKit = false;
  for (const { name, text } of files.filter((file) => isArtboard(file.name))) {
    const judged = artboardProblem(name, text, names);
    if (judged.problem !== undefined) return judged.problem;
    loadsKit ||= judged.loadsKit;
  }
  return loadsKit && canvas?.kit === undefined
    ? `the artboards load the installed kit from ${kitFolder}, and canvas.kit names no version: give the commit puni dash ui design-system wrote in meta.ref of the system's tokens.json`
    : undefined;
}

/** Covers the files, in any order, and the canvas with the versions of canvas and kit; not `changed`. */
export function mockupDigest({ files, canvas }: PuniMockup): string {
  const sorted = files.toSorted((left, right) => (left.name < right.name ? -1 : 1));
  return digestOfDraft({ files: sorted, ...(canvas === undefined ? {} : { canvas }) });
}
