import { scrubbedFields } from '@puni-monorepo/shared-failures';
import { refuseOversizedFiles } from './file-caps';
import { PuniUiDesignFileRefused } from './failures';
import { systemReadme } from './readme';
import type { PuniLeftOutToken } from './tokens-file';

/** A component of the kit with a card: its export and its examples file's key in PuniUi.examples. */
export interface PuniCardComponent {
  readonly name: string;
  readonly examples: string;
}

/** What the tree is built from beside the files main.ts builds. */
export interface PuniSystemSource {
  readonly title: string;
  readonly namespace: string;
  /** The commit PuniUi carries, whole. */
  readonly commit: string;
  readonly reactVersion: string;
  readonly reactDomVersion: string;
  readonly components: readonly PuniCardComponent[];
  readonly leftOut: readonly PuniLeftOutToken[];
  /** When the tree is built, as an ISO time. */
  readonly at: string;
}

/** The file every preview loads as React, react19.js, which installs React DOM 19 too. */
const reactFile = 'components/lib/react19.js';

/** React DOM's entry of the libraries, a stub: react19.js has already installed it. */
const reactDomFile = 'components/lib/react-dom.js';

/** The canvas runtime's line, which an artboard keeps exactly as given. */
const runtimeLine = '<script src="./support.js"></script>';

/**
 * The files of a trial canvas, by path under project/: the head lines of an artboard, and the probe
 * artboard, which a trial copies to the root of a canvas. They stand in the system, under project/
 * like every file of the tree, and an install need not copy them to ds/.
 */
const canvasFiles = { head: 'canvas/head.html', probe: 'canvas/Probe.dc.html' } as const;

/** The ref of tokens.json's meta for `commit`: main and the commit's first eight characters. */
export function sourceRef(commit: string): string {
  return `main@${commit.slice(0, 8)}`;
}

/**
 * The folder a canvas installs a system in under ds/, which the installing agent makes from the
 * namespace: lower case, each run of other characters one hyphen, so PuniUi gives puniui.
 */
function installFolder(namespace: string): string {
  return namespace
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/gu, '-')
    .replaceAll(/^-|-$/gu, '');
}

/**
 * An artboard's head lines for the system installed under ds/`folder`/, in load order: react19.js
 * on the line before the canvas runtime support.js, whose React 18 it keeps from taking the page,
 * then tokens.css, bundle.css, which must follow tokens.css, and bundle.js. The README and the
 * probe artboard are written from these lines.
 */
function headLines(folder: string): readonly string[] {
  const at = (file: string) => `ds/${folder}/${file}`;
  return [
    `<script src="${at(reactFile)}"></script>`,
    runtimeLine,
    `<link rel="stylesheet" href="${at('tokens.css')}">`,
    `<link rel="stylesheet" href="${at('components/bundle.css')}">`,
    `<script src="${at('components/bundle.js')}"></script>`,
  ];
}

/**
 * design-system.json, the index Claude Design opens the system by: its marker, the title, the
 * namespace, editing code, which makes the page read-only and synced from code, and the React pair
 * every preview loads, each a file of the system relative to project/ with all four keys, since a
 * library at any version but 18 that is not one turns the previews static. It has no source key,
 * which there means an unfinished migration.
 */
function systemIndex(source: PuniSystemSource): Readonly<Record<string, unknown>> {
  return {
    v: 3,
    layout: 'files',
    createdOnFiles: { v: 1, at: source.at },
    title: source.title,
    namespace: source.namespace,
    editing: 'code',
    libraries: [
      { name: 'react', version: source.reactVersion, global: 'React', file: reactFile },
      {
        name: 'react-dom',
        version: source.reactDomVersion,
        global: 'ReactDOM',
        file: reactDomFile,
      },
    ],
    sections: {},
    groups: [],
    assetGroups: {},
    blobs: {},
    docs: { readme: 'project/README.md', sections: [] },
    lastChange: {
      by: 'puni dash ui design-system',
      at: source.at,
      via: 'puni CLI from puni-01',
      note: `Built from ${sourceRef(source.commit)}.`,
    },
  };
}

/**
 * The card of `component`: its marker, one root element and one script mounting every example of
 * its examples file from window.<namespace>.examples as it is, with a space between two. The frame
 * preloads tokens.css, bundle.css, the libraries and bundle.js, so the card links none of them.
 */
function card(namespace: string, component: PuniCardComponent): string {
  return [
    '<!-- @dsCard group="Components" height=120 -->',
    '<div id="root"></div>',
    '<script>',
    `const examples = window.${namespace}.examples[${JSON.stringify(component.examples)}];`,
    'const shown = Object.entries(examples).map(([name, example]) =>',
    "  React.createElement(React.Fragment, { key: name }, example, ' '),",
    ');',
    "ReactDOM.createRoot(document.getElementById('root')).render(shown);",
    '</script>',
    '',
  ].join('\n');
}

/**
 * The probe artboard for a trial canvas: the head lines, React's version and the commit of the
 * system's global, and each component mounted with x-import once as it is and once inside an
 * element with data-theme dark.
 */
function probeArtboard(source: PuniSystemSource, lines: readonly string[]): string {
  const mounts = source.components.map(
    ({ name }) =>
      `<x-import component-from-global-scope="${source.namespace}.${name}">${name}</x-import>`,
  );
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Probe</title>',
    ...lines,
    '</head>',
    '<body>',
    '<x-dc>',
    `<p>React {{reactVersion}}, ${source.namespace} {{commit}}</p>`,
    ...mounts,
    '<div data-theme="dark">',
    ...mounts,
    '</div>',
    '</x-dc>',
    '<script type="text/x-dc" data-dc-script>',
    'class Component extends DCLogic {',
    '  renderVals() {',
    `    return { reactVersion: window.React.version, commit: window.${source.namespace}.commit };`,
    '  }',
    '}',
    '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** Names Claude Design refuses in a system or a canvas install, wherever they stand. */
const refusedNames = new Set([
  'package.json',
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
  'yarn.lock',
  'pnpm-lock.yaml',
  'deno.lock',
  'tsconfig.json',
  'bunfig.toml',
  'deno.json',
  'CLAUDE.md',
  'AGENTS.md',
  'node_modules',
]);

/** Why Claude Design refuses `path`, or undefined when it takes it. */
function refusalOf(path: string): string | undefined {
  if (/[\\%:;]/u.test(path)) return 'it holds a backslash, %, : or ;';
  for (const segment of path.split('/')) {
    if (segment === '..') return 'it holds ..';
    if (segment.startsWith('.')) return 'it names a dot-file';
    if (refusedNames.has(segment)) return `it names ${segment}`;
    if (/~\d+(?:\.|$)/u.test(segment)) return 'it has a name like NAME~1';
  }
  return undefined;
}

/**
 * Every file of the tree by its path under --out, all under project/: the system's files, which an
 * install copies to ds/<installFolder>/ of a canvas, `built`, those main.ts builds, by path under
 * project/, and the two files of a trial canvas under project/canvas/, head.html with the head lines
 * and Probe.dc.html. Each is checked on the text returned, which is the text written, so nothing is
 * written when one fails.
 *
 * @throws PuniUiDesignFileRefused naming a path Claude Design refuses.
 * @throws PuniUiDesignFileOverCap naming a file over Claude Design's cap on its bytes.
 */
export function systemTreeFiles({
  source,
  tokensJson,
  tokensCss,
  built,
}: {
  readonly source: PuniSystemSource;
  readonly tokensJson: Readonly<Record<string, unknown>>;
  readonly tokensCss: string;
  readonly built: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const folder = installFolder(source.namespace);
  const lines = headLines(folder);
  const system = new Map<string, string>([
    ['design-system.json', `${JSON.stringify(scrubbedFields(systemIndex(source)), null, 2)}\n`],
    ['tokens.json', `${JSON.stringify(scrubbedFields(tokensJson), null, 2)}\n`],
    ['tokens.css', tokensCss],
    [reactDomFile, `/* React DOM ${source.reactDomVersion} is installed by ${reactFile}. */\n`],
    ...source.components.map((component): [string, string] => [
      `components/${component.name}/preview.html`,
      card(source.namespace, component),
    ]),
  ]);
  const readme = systemReadme({
    title: source.title,
    namespace: source.namespace,
    folder,
    lines,
    files: ['README.md', ...system.keys(), ...built.keys()].toSorted(),
    canvasFiles,
    components: source.components.map(({ name }) => name),
    leftOut: source.leftOut,
  });
  const files = new Map<string, string>(
    [
      ...system,
      ['README.md', readme] as const,
      [canvasFiles.head, `${lines.join('\n')}\n`] as const,
      [canvasFiles.probe, probeArtboard(source, lines)] as const,
      ...built,
    ].map(([path, text]): [string, string] => [`project/${path}`, text]),
  );
  for (const path of files.keys()) {
    const problem = refusalOf(path);
    if (problem !== undefined)
      throw new PuniUiDesignFileRefused({ details: { file: path, problem } });
  }
  refuseOversizedFiles(files);
  return files;
}
