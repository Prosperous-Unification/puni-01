// These cases reach the design app through its command and the files it writes, so that each runs,
// and fails by itself, on a base without the files of the tree.
import { afterAll, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { puniDesignChecks, puniDesignRules, readPuniTokens } from '@puni-monorepo/ui-kit';

const root = new URL('../../../../../', import.meta.url).pathname;
const scratchDirectories: string[] = [];

afterAll(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

/** A run of `puni dash ui design-system`: where it wrote, how it exited and what it printed. */
interface CommandRun {
  readonly out: string;
  readonly exitCode: number;
  readonly stdout: string;
  /** Its standard output and error together. */
  readonly printed: string;
}

/** What a run is given: --title or none, and the files that stand in for the command's own. */
interface CommandInput {
  readonly title?: string;
  /** By path in the directory PUNI_UI_DESIGN_OVERRIDES names, the text of each file. */
  readonly overrides?: Readonly<Record<string, string>>;
}

const runs = new Map<string, CommandRun>();

/**
 * The command line, environment and empty scratch --out of a run given `input`; the files of
 * `overrides` are written to a scratch directory that PUNI_UI_DESIGN_OVERRIDES names.
 */
function prepareRun({ title, overrides }: CommandInput): {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: string;
} {
  const out = mkdtempSync(join(tmpdir(), 'puni-design-tree-'));
  scratchDirectories.push(out);
  const env: Record<string, string | undefined> = { ...process.env, CLAUDECODE: '0', AGENT: '0' };
  if (overrides !== undefined) {
    const directory = mkdtempSync(join(tmpdir(), 'puni-design-overrides-'));
    scratchDirectories.push(directory);
    for (const [path, text] of Object.entries(overrides)) {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), text);
    }
    env['PUNI_UI_DESIGN_OVERRIDES'] = directory;
  }
  const command = ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-system'];
  const options = ['--out', out, ...(title === undefined ? [] : ['--title', title])];
  return { argv: [...command, ...options], env, out };
}

/**
 * `puni dash ui design-system` run from the repository's root with `input`, once a `label` for the
 * file's cases, into an empty scratch directory: the first case that asks runs it.
 */
function runCommand(label: string, input: CommandInput = {}): CommandRun {
  const done = runs.get(label);
  if (done !== undefined) return done;
  const { argv, env, out } = prepareRun(input);
  const ran = Bun.spawnSync([...argv], { cwd: root, env });
  const run = {
    out,
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    printed: `${ran.stdout.toString()}${ran.stderr.toString()}`,
  };
  runs.set(label, run);
  return run;
}

/**
 * The runs of `wanted`, by label and input, as runCommand gives them, those not yet run started
 * together, so that a case of several runs takes about as long as one.
 */
async function runCommandsTogether(
  wanted: readonly (readonly [label: string, input: CommandInput])[],
): Promise<readonly CommandRun[]> {
  await Promise.all(
    wanted.map(async ([label, input]) => {
      if (runs.has(label)) return;
      const { argv, env, out } = prepareRun(input);
      const child = Bun.spawn([...argv], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      runs.set(label, { out, exitCode, stdout, printed: `${stdout}${stderr}` });
    }),
  );
  return wanted.map(([label, input]) => runCommand(label, input));
}

/**
 * The directory `puni dash ui design-system` writes, given `title` or none, the command run once a
 * title for the file's cases.
 */
function readDesignSystem(title?: string): string {
  const run = runCommand(`title ${title ?? 'by default'}`, title === undefined ? {} : { title });
  if (run.exitCode !== 0) {
    throw new Error(`puni dash ui design-system exited ${String(run.exitCode)}: ${run.printed}`);
  }
  return run.out;
}

/** What the command printed as it wrote the tree built with `title`, or none. */
function readOutput(title?: string): string {
  readDesignSystem(title);
  return runs.get(`title ${title ?? 'by default'}`)?.stdout ?? '';
}

/** The text of the file at `path` under --out. */
function readOut(path: string, title?: string): string {
  return readFileSync(join(readDesignSystem(title), path), 'utf8');
}

/** What these cases read of design-system.json. */
interface SystemIndex {
  readonly createdOnFiles: { readonly v: number; readonly at: string };
  readonly title: string;
  readonly namespace: string;
  readonly editing: string;
  readonly libraries: readonly { name: string; global: string; file: string }[];
  readonly docs: unknown;
}

function readIndex(title?: string): SystemIndex {
  return JSON.parse(readOut('project/design-system.json', title)) as SystemIndex;
}

function readTokensJson(title?: string): TokensJson {
  return JSON.parse(readOut('project/tokens.json', title)) as TokensJson;
}

/** Every file under `directory`, by its path from it. */
function listFiles(directory: string): readonly string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)));
}

/** Why Claude Design's types refuse `path` in a system or a canvas install, or undefined. */
function refusalOf(path: string): string | undefined {
  const names = [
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
  ];
  if (/[\\%:;]/u.test(path)) return 'a backslash, %, : or ;';
  return path.split('/').some((segment) => segment === '..')
    ? '..'
    : path
        .split('/')
        .map((segment) =>
          names.includes(segment)
            ? segment
            : segment.startsWith('.')
              ? 'a dot-file'
              : /~\d+(?:\.|$)/u.test(segment)
                ? 'a name like NAME~1'
                : undefined,
        )
        .find((found) => found !== undefined);
}

test('[p20] the index, libraries and paths have the shapes Claude Design reads', () => {
  const tree = readDesignSystem();
  const index = readIndex();
  const { libraries } = index;
  const files = listFiles(tree);
  const ownFiles = files.filter(
    (path) => !/components\/(?:lib\/react19|bundle)\.(?:js|css)$/u.test(path),
  );
  expect({
    marker: index.createdOnFiles.v,
    markedAt: Number.isNaN(Date.parse(index.createdOnFiles.at)),
    title: index.title,
    namespace: index.namespace,
    editing: index.editing,
    pair: libraries.map(({ name, global }) => [name, global]),
    keys: libraries.map((library) => Object.keys(library).sort()),
    inLib: libraries.map(({ file }) => file.startsWith('components/lib/')),
    present: libraries.map(({ file }) => existsSync(join(tree, 'project', file))),
    readme: index.docs,
    source: 'source' in index,
    refused: files.flatMap((path) => {
      const refusal = refusalOf(path);
      return refusal === undefined ? [] : [`${path}: ${refusal}`];
    }),
    outsideProject: files.filter((path) => !path.startsWith('project/')),
    cover: ownFiles.filter((path) => /\bcover\b/iu.test(path) || /\bcover\b/iu.test(readOut(path))),
    artifactLinks: ownFiles.filter((path) => /claude\.ai|\/artifact\//iu.test(readOut(path))),
  }).toEqual({
    marker: 1,
    markedAt: false,
    title: 'PUNI UI',
    namespace: 'PuniUi',
    editing: 'code',
    pair: [
      ['react', 'React'],
      ['react-dom', 'ReactDOM'],
    ],
    keys: [
      ['file', 'global', 'name', 'version'],
      ['file', 'global', 'name', 'version'],
    ],
    inLib: [true, true],
    present: [true, true],
    readme: { readme: 'project/README.md', sections: [] },
    source: false,
    refused: [],
    outsideProject: [],
    cover: [],
    artifactLinks: [],
  });
  expect(libraries[0]?.file).toBe('components/lib/react19.js');
}, 60_000);

/** The title each of the four files that give one gives, in the tree built with `title`. */
function readTitles(title?: string): readonly string[] {
  return [
    readIndex(title).title,
    readTokensJson(title).name,
    /^\/\* (.*) — generated from tokens\.json \*\/$/u.exec(
      readOut('project/tokens.css', title).split('\n', 1)[0] ?? '',
    )?.[1] ?? 'no title on line 1',
    /^# (.*)$/u.exec(readOut('project/README.md', title).split('\n', 1)[0] ?? '')?.[1] ??
      'no heading on line 1',
  ];
}

test('[p20] the tree carries the title the command is given, PUNI UI by default', () => {
  const trial = 'PUNI UI trial';
  expect({
    given: readTitles(trial),
    namespace: readIndex(trial).namespace,
    repo: readTokensJson(trial).meta.repo,
    byDefault: readTitles(),
  }).toEqual({
    given: [trial, trial, trial, trial],
    namespace: 'PuniUi',
    repo: 'Prosperous-Unification/puni-01',
    byDefault: ['PUNI UI', 'PUNI UI', 'PUNI UI', 'PUNI UI'],
  });
}, 60_000);

/** The declarations of the rule of tokens.css whose selector is `selector`. */
function readRule(css: string, selector: string): ReadonlyMap<string, string> {
  const start = css.indexOf(`\n${selector} {\n`);
  if (start === -1) return new Map();
  const block = css.slice(start + selector.length + 4, css.indexOf('\n}', start + 1));
  return new Map(
    block
      .split('\n')
      .map((line) => /^ {2}(--[\w-]+): (.*);$/u.exec(line))
      .flatMap((match) => (match === null ? [] : [[match[1] ?? '', match[2] ?? ''] as const])),
  );
}

interface TokensJson {
  readonly name: string;
  readonly meta: { source: unknown; repo: string; ref: string };
  readonly color: { tokens: { name: string; value: { light: string; dark: string } }[] };
  readonly type: {
    families: Record<string, string>;
    groups: {
      name: string;
      family: string;
      styles: { name: string; fontSize: string; lineHeight: string; fontWeight: number }[];
    }[];
  };
  readonly [family: string]: unknown;
}

/** The families of tokens.json but colour and type. */
function readFamilies(json: TokensJson): ReadonlyMap<string, { name: string; value: string }[]> {
  return new Map(
    Object.entries(json)
      .filter(([key]) => !['name', 'version', 'meta', 'color', 'type'].includes(key))
      .map(([key, family]) => [
        key,
        (family as { tokens: { name: string; value: string }[] }).tokens,
      ]),
  );
}

test('[p20] tokens.json and tokens.css equal what readPuniTokens returns', () => {
  const tokens = readPuniTokens({
    theme: readFileSync(join(root, 'libs/puni/ui/kit/src/theme.css'), 'utf8'),
    defaults: readFileSync(Bun.resolveSync('tailwindcss/theme.css', root), 'utf8'),
  });
  const css = readOut('project/tokens.css');
  const json = readTokensJson();
  const light = readRule(css, ':root, [data-theme="light"]');
  const dark = readRule(css, '[data-theme="dark"]');
  const rest = readRule(css, ':root');
  const families = [...readFamilies(json).values()].flat();
  const styles = json.type.groups.flatMap(({ styles: list }) => list);
  const leftOut = [...readOut('project/README.md').matchAll(/^- `(--[\w-]+)`: .+\.$/gmu)].map(
    ([, name]) => name,
  );
  const allNames = [...json.color.tokens, ...families].map(({ name }) => name);
  const differing = [...tokens].flatMap(([name, token]) => {
    const bare = name.slice(2);
    if (token.kind === 'colour') {
      const listed = json.color.tokens.find((entry) => entry.name === bare);
      const same =
        light.get(name) === token.light &&
        dark.get(name) === token.dark &&
        listed?.value.light === token.light &&
        listed.value.dark === token.dark;
      return same ? [] : [name];
    }
    const declared = rest.get(name);
    const literal = /(?<![\w-])(?:var|calc|--theme)\(/u.test(token.value)
      ? declared !== undefined && !/(?<![\w-])(?:var|calc|--theme)\(/u.test(declared)
      : declared === token.value;
    const face = /^--font-([a-z\d-]+)$/u.exec(name)?.[1];
    const size = /^--text-([a-z\d]+)(--line-height)?$/u.exec(name);
    const style = styles.find(({ name: styleName }) => styleName === `text-${size?.[1] ?? ''}`);
    const inJson =
      families.some((entry) => entry.name === bare && entry.value === declared) ||
      (face !== undefined && json.type.families[face] === declared) ||
      (size !== null && size[2] === undefined && style?.fontSize === declared) ||
      (size !== null && size[2] !== undefined && style?.lineHeight === declared) ||
      leftOut.includes(name);
    return literal && inJson ? [] : [name];
  });
  const values = JSON.stringify({ ...json, meta: undefined });
  expect({
    differing,
    namesUnique: new Set(allNames).size === allNames.length,
    functions: /(?<![\w-])(?:calc|var|url)\(/iu.test(values),
    leftOutNamed: leftOut.length > 0,
  }).toEqual({ differing: [], namesUnique: true, functions: false, leftOutNamed: true });
}, 60_000);

/** The files `html` loads in head lines, by their src or href, in order. */
function readLoads(html: string): readonly string[] {
  return [...html.matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/gu)].map(
    ([, path]) => path ?? '',
  );
}

test('[p10] the README, the head lines and the probe load react19.js before support.js', () => {
  const readme = readOut('project/README.md');
  const block = /```html\n([\s\S]*?)```/u.exec(readme)?.[1] ?? '';
  const head = readOut('project/canvas/head.html');
  const probe = readOut('project/canvas/Probe.dc.html');
  const probeHead = /<head>([\s\S]*?)<\/head>/u.exec(probe)?.[1] ?? '';
  const loads = readLoads(head);
  expect({
    loads,
    readme: readLoads(block),
    probe: readLoads(probeHead),
    required: /React 19 file, `ds\/puniui\/components\/lib\/react19\.js`, is required/u.test(
      readme,
    ),
    refusal: /bundle\.js` refuses to run/u.test(readme),
    mounted: [...probe.matchAll(/component-from-global-scope="PuniUi\.PuniButton"/gu)].length,
    panes: [
      ...probe.matchAll(
        /<div data-theme="(\w+)" style="[^"]*background: var\(--color-background\)/gu,
      ),
    ].map(([, theme]) => theme),
    versionInLightPane: /<div data-theme="light"[^>]*>\n<p>React \{\{reactVersion\}\}/u.test(probe),
  }).toEqual({
    loads: [
      'ds/puniui/components/lib/react19.js',
      './support.js',
      'ds/puniui/tokens.css',
      'ds/puniui/components/bundle.css',
      'ds/puniui/components/bundle.js',
    ],
    readme: loads,
    probe: loads,
    required: true,
    refusal: true,
    mounted: 2,
    panes: ['light', 'dark'],
    versionInLightPane: true,
  });
}, 60_000);

test('[p20] tokens.json names puni-01 and the commit it was built from', () => {
  const { meta } = readTokensJson();
  const page = createContext({ TextEncoder, crypto });
  runInContext('globalThis.window = globalThis;', page);
  runInContext(readOut('project/components/lib/react19.js'), page);
  runInContext(readOut('project/components/bundle.js'), page);
  const commit = String(runInContext('window.PuniUi.commit', page));
  const short = /^main@([\da-f]{7,40})$/u.exec(meta.ref)?.[1] ?? '';
  expect({
    source: meta.source,
    repo: meta.repo,
    refIsShortCommit: short !== '' && commit.startsWith(short),
  }).toEqual({ source: 'github', repo: 'Prosperous-Unification/puni-01', refIsShortCommit: true });
}, 60_000);

test('[p20] tokens.json keeps to the names, value shapes and caps of the page', () => {
  const text = readOut('project/tokens.json');
  const json = JSON.parse(text) as TokensJson;
  const families = readFamilies(json);
  const length = /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%)?$/u;
  const named = [...json.color.tokens, ...[...families.values()].flat()].map(({ name }) => name);
  const styles = json.type.groups.flatMap(({ styles: list }) => list);
  const shadows = families.get('shadow') ?? [];
  const plain = [...families].filter(([family]) => family !== 'shadow').flatMap(([, list]) => list);
  expect({
    badNames: named.filter((name) => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(name)),
    badStyles: styles
      .filter(
        ({ fontSize, lineHeight, fontWeight }) =>
          !length.test(fontSize) ||
          !(length.test(lineHeight) && (/[a-z%]$/u.test(lineHeight) || Number(lineHeight) < 10)) ||
          !(fontWeight >= 1 && fontWeight <= 1000),
      )
      .map(({ name }) => name),
    badFaces: Object.entries(json.type.families)
      .filter(([, stack]) => stack.length > 200 || /\w\(/u.test(stack))
      .map(([key]) => key),
    badShadows: shadows.filter(({ value }) => value.length > 400).map(({ name }) => name),
    badValues: plain
      .filter(({ value }) => value.length > 200 || /\w\(/u.test(value))
      .map(({ name }) => name),
    faces: Object.keys(json.type.families).length <= 12,
    families: families.size <= 12,
    crowded: [...families].filter(([, list]) => list.length > 60).map(([family]) => family),
    styles: styles.length <= 80,
    colours: json.color.tokens.length <= 600,
    withinSize: new TextEncoder().encode(text).byteLength <= 512 * 1024,
  }).toEqual({
    badNames: [],
    badStyles: [],
    badFaces: [],
    badShadows: [],
    badValues: [],
    faces: true,
    families: true,
    crowded: [],
    styles: true,
    colours: true,
    withinSize: true,
  });
}, 60_000);

test('[p20] every file of the tree is under project/', () => {
  const tree = readDesignSystem();
  const readme = readOut('project/README.md');
  expect({
    outside: listFiles(tree).filter((path) => !path.startsWith('project/')),
    canvas: ['project/canvas/head.html', 'project/canvas/Probe.dc.html'].map((path) =>
      existsSync(join(tree, path)),
    ),
    named: ['`canvas/head.html`', '`canvas/Probe.dc.html`'].map((path) => readme.includes(path)),
  }).toEqual({ outside: [], canvas: [true, true], named: [true, true] });
}, 60_000);

/**
 * What `code`, a module bun runs from the design app's directory, whose tsconfig.json maps the kit's
 * import, prints as JSON on its last line: how a
 * case gives a function of the app an input the command takes from no option, in a process of its
 * own, so that the case still fails by itself on a base without the function.
 */
function readEvaluated(code: string): unknown {
  const ran = Bun.spawnSync(['bun', '--eval', code], { cwd: join(root, 'apps/puni/ui/design') });
  if (ran.exitCode !== 0) {
    throw new Error(`bun --eval exited ${String(ran.exitCode)}: ${ran.stderr.toString()}`);
  }
  return JSON.parse(ran.stdout.toString().trim().split('\n').at(-1) ?? 'null');
}

/** The path bun imports the app's module `name` from. */
function appModule(name: string): string {
  return JSON.stringify(join(root, 'apps/puni/ui/design/src', `${name}.ts`));
}

/** A source of the tree for systemTreeFiles, in the code a case evaluates, with `leftOut`. */
function writeSource(leftOut: string): string {
  return `{
    title: 'PUNI UI',
    namespace: 'PuniUi',
    commit: '0'.repeat(40),
    reactVersion: '19.0.0',
    reactDomVersion: '19.0.0',
    components: [
      {
        name: 'PuniButton',
        examples: 'components/button.examples.tsx',
        docText: 'Starts an action.',
        props: 'export interface PuniButtonProps { disabled?: boolean }',
        typeImports: [],
      },
    ],
    leftOut: ${leftOut},
    at: new Date(0).toISOString(),
  }`;
}

/** The run whose title is long enough that the README, which gives it twice, alone is past 64 KB. */
const longTitleRun = ['a README over its cap', { title: 'T'.repeat(40_000) }] as const;

test('[p20] each cap is checked on the bytes written', () => {
  const { exitCode, printed, out } = runCommand(...longTitleRun);
  // systemTreeFiles, which the command builds every file with before it writes any, given each
  // input alone; tokens.json's is under the cap as one line and over it as the indented JSON.
  const refused = readEvaluated(`
    import { systemTreeFiles } from ${appModule('system-tree')};
    const built = [
      ['components/lib/react19.js', '/* React */'],
      ['components/bundle.js', '/* PuniUi */'],
      ['components/bundle.css', '/* kit */'],
    ];
    const build = ({ tokensJson = { name: 'PUNI UI', version: 1 }, files = [] }) => {
      try {
        systemTreeFiles({
          source: ${writeSource('[]')},
          tokensJson,
          tokensCss: '',
          built: new Map([...built, ...files]),
        });
        return 'written';
      } catch (error) {
        return error.message;
      }
    };
    const indentedOnly = { name: 'PUNI UI', version: 1, list: Array.from({ length: 80000 }, () => 1) };
    console.log(JSON.stringify({
      compactUnderCap: JSON.stringify(indentedOnly).length < 512000,
      tokensJson: build({ tokensJson: indentedOnly }),
      bundleCss: build({ files: [['components/bundle.css', 'a'.repeat(2000001)]] }),
      react19: build({ files: [['components/lib/react19.js', 'a'.repeat(2000001)]] }),
      readme: build({ files: [['components/PuniButton/README.md', 'a'.repeat(64001)]] }),
      atCaps: build({
        files: [
          ['components/bundle.css', 'a'.repeat(2000000)],
          ['components/lib/react19.js', 'a'.repeat(2000000)],
        ],
      }),
    }));
  `);
  const results = refused as Readonly<Record<string, unknown>>;
  /** `file` refused at `cap` when the message says so, else what the result was. */
  const readRefusal = (key: string, file: string, cap: string) => {
    const message = String(results[key]);
    return message.startsWith(`${file} would be `) && message.includes(`cap of ${cap} `)
      ? `${file} refused at ${cap}`
      : message;
  };
  expect({
    commandSucceeded: exitCode === 0,
    commandNames: [/project\/README\.md/u.test(printed), /64 KB/u.test(printed)],
    commandWrote: listFiles(out),
    compactUnderCap: results['compactUnderCap'],
    refused: [
      readRefusal('tokensJson', 'project/tokens.json', '512 KB'),
      readRefusal('bundleCss', 'project/components/bundle.css', '2 MB'),
      readRefusal('react19', 'project/components/lib/react19.js', '2 MB'),
      readRefusal('readme', 'project/components/PuniButton/README.md', '64 KB'),
    ],
    atCaps: results['atCaps'],
  }).toEqual({
    commandSucceeded: false,
    commandNames: [true, true],
    commandWrote: [],
    compactUnderCap: true,
    refused: [
      'project/tokens.json refused at 512 KB',
      'project/components/bundle.css refused at 2 MB',
      'project/components/lib/react19.js refused at 2 MB',
      'project/components/PuniButton/README.md refused at 64 KB',
    ],
    atCaps: 'written',
  });
}, 60_000);

/** What a case reads of a tree built from the committed theme and `unreadable` tokens beside it. */
interface UnreadableBuild {
  readonly json: string;
  readonly tokensCss: string;
  readonly readme: string;
  readonly report: readonly string[];
  readonly committedReport: readonly string[];
}

test('[p20] a value in a unit the page cannot read is left out and reported', () => {
  const unreadable = new Map([
    ['--container-measure', '60ch'],
    ['--blur-screen', '2vw'],
  ]);
  const built = readEvaluated(`
    import { readFileSync } from 'node:fs';
    import { readPuniTokens } from '@puni-monorepo/ui-kit';
    import { leftOutReport, tokensFile, tokensStylesheet } from ${appModule('tokens-file')};
    import { systemTreeFiles } from ${appModule('system-tree')};
    const theme = readPuniTokens({
      theme: readFileSync(${JSON.stringify(join(root, 'libs/puni/ui/kit/src/theme.css'))}, 'utf8'),
      defaults: readFileSync(Bun.resolveSync('tailwindcss/theme.css', ${JSON.stringify(root)}), 'utf8'),
    });
    const tokens = new Map([
      ...theme,
      ...${JSON.stringify([...unreadable])}.map(([name, value]) => [name, { kind: 'value', value }]),
    ]);
    const meta = {
      source: 'github',
      repo: 'Prosperous-Unification/puni-01',
      ref: 'main@00000000',
      package: 'libs/puni/ui/kit',
      paths: { tokens: ['src/theme.css'] },
      components: ['PuniButton'],
      synced: '2026-01-01',
    };
    const { json, leftOut } = tokensFile({ title: 'PUNI UI', tokens, meta });
    const tokensCss = tokensStylesheet({ title: 'PUNI UI', tokens });
    const files = systemTreeFiles({
      source: ${writeSource('leftOut')},
      tokensJson: json,
      tokensCss,
      built: new Map(),
    });
    console.log(JSON.stringify({
      json: JSON.stringify(json),
      tokensCss,
      readme: files.get('project/README.md'),
      report: leftOutReport(leftOut),
      committedReport: leftOutReport(tokensFile({ title: 'PUNI UI', tokens: theme, meta }).leftOut),
    }));
  `) as UnreadableBuild;
  const names = [...unreadable.keys()].map((name) => name.slice(2));
  // The command prints these lines: for the committed theme, what it printed is this report.
  const printed = readOutput()
    .split('\n')
    .filter((line) => line.startsWith('left out of tokens.json'));
  expect({
    inJson: built.json.match(new RegExp(names.join('|'), 'gu')) ?? [],
    inCss: [...unreadable].map(([name, value]) => built.tokensCss.includes(`  ${name}: ${value};`)),
    inReadme: [...unreadable].map(([name, value]) =>
      new RegExp(`^- \`${name}\`: it comes to ${value}, .+\\.$`, 'mu').test(built.readme),
    ),
    inReport: [...unreadable].map(([name, value]) =>
      built.report.some((line) => line.includes(`${name}, it comes to ${value}`)),
    ),
    commandPrints: printed,
  }).toEqual({
    inJson: [],
    inCss: [true, true],
    inReadme: [true, true],
    inReport: [true, true],
    commandPrints: [...built.committedReport],
  });
}, 60_000);

/** The committed theme.css with `lines` declared at the end of its @theme block. */
function writeThemeWith(lines: readonly string[]): string {
  const theme = readFileSync(join(root, 'libs/puni/ui/kit/src/theme.css'), 'utf8');
  const end = theme.lastIndexOf('}');
  return `${theme.slice(0, end)}${lines.map((line) => `  ${line}\n`).join('')}${theme.slice(end)}`;
}

/** The text of `path` under the --out of `run`, or undefined when the run wrote none. */
function readWritten(run: CommandRun, path: string): string | undefined {
  const file = join(run.out, path);
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

// eslint-disable-next-line puni/test-priority -- the plan names this case [p21], the title its build finds it by; it runs with every case of the file
test('[p21] an unreadable font size is dropped before any line-height lookup', () => {
  const run = runCommand('a font size in vw with no line height', {
    overrides: { 'theme.css': writeThemeWith(['--text-fluid: 2vw;']) },
  });
  const json = readWritten(run, 'project/tokens.json');
  const styles =
    json === undefined
      ? ['no tokens.json']
      : (JSON.parse(json) as TokensJson).type.groups.flatMap(({ styles: list }) =>
          list.map(({ name }) => name),
        );
  const reason = /the style text-fluid is dropped whole: it comes to 2vw, .+/u;
  const readme = readWritten(run, 'project/README.md') ?? '';
  const printed = run.stdout
    .split('\n')
    .filter((line) => line.startsWith('left out of tokens.json') && line.includes('--text-fluid'));
  expect({
    exitCode: run.exitCode,
    styled: styles.filter((name) => name === 'text-fluid' || name === 'no tokens.json'),
    kitStyles: styles.includes('text-base'),
    inCss: readWritten(run, 'project/tokens.css')?.includes('  --text-fluid: 2vw;\n') ?? false,
    readme: readme
      .split('\n')
      .filter((line) => line.includes('--text-fluid'))
      .map((line) => line.startsWith('- `--text-fluid`: ') && reason.test(line)),
    printed: printed.map((line) => reason.test(line)),
  }).toEqual({
    exitCode: 0,
    styled: [],
    kitStyles: true,
    inCss: true,
    readme: [true],
    printed: [true],
  });
}, 60_000);

// eslint-disable-next-line puni/test-priority -- the plan names this case [p21], the title its build finds it by; it runs with every case of the file
test('[p21] the command refuses every over-cap file and writes nothing', async () => {
  // 300 colours whose values, about 900 characters each, put the indented tokens.json past 512 KB
  // within the cap of 600 colours, and leave bundle.css, which repeats them once, under 2 MB.
  const longColours = Array.from(
    { length: 300 },
    (_, index) =>
      `--color-long-${String(index)}: light-dark(oklch(0.${'5'.repeat(900)} 0 0), oklch(0.${'4'.repeat(900)} 0 0));`,
  );
  const refusals = [
    {
      file: 'project/tokens.json',
      cap: '512 KB',
      run: [
        'a tokens.json over its cap',
        { overrides: { 'theme.css': writeThemeWith(longColours) } },
      ],
    },
    {
      file: 'project/components/bundle.css',
      cap: '2 MB',
      run: [
        'a bundle.css over its cap',
        { overrides: { 'components/bundle.css': 'a'.repeat(2_000_001) } },
      ],
    },
    {
      file: 'project/components/lib/react19.js',
      cap: '2 MB',
      run: [
        'a react19.js over its cap',
        { overrides: { 'components/lib/react19.js': 'a'.repeat(2_000_001) } },
      ],
    },
    { file: 'project/README.md', cap: '64 KB', run: longTitleRun },
  ] as const;
  const ran = await runCommandsTogether(refusals.map(({ run }) => run));
  expect(
    refusals.map(({ file, cap }, index) => {
      const run = ran[index];
      return {
        file,
        refused: run !== undefined && run.exitCode !== 0,
        named:
          run !== undefined &&
          run.printed.includes(`${file} would be `) &&
          run.printed.includes(`cap of ${cap} `),
        wrote: run === undefined ? ['no run'] : listFiles(run.out),
      };
    }),
  ).toEqual(refusals.map(({ file }) => ({ file, refused: true, named: true, wrote: [] })));
}, 60_000);

/**
 * The command run once over each scratch --out, all together, after `seed` writes each one's files
 * by path under it; for each, how it exited and which of `asked`, paths under --out, stand after it.
 */
async function rebuildOver(
  seeds: readonly Readonly<Record<string, string>>[],
  asked: readonly string[],
): Promise<readonly { exitCode: number; standing: readonly string[] }[]> {
  return Promise.all(
    seeds.map(async (seed) => {
      const { argv, env, out } = prepareRun({});
      for (const [path, text] of Object.entries(seed)) {
        mkdirSync(dirname(join(out, path)), { recursive: true });
        writeFileSync(join(out, path), text);
      }
      const child = Bun.spawn([...argv], { cwd: root, env, stdout: 'ignore', stderr: 'ignore' });
      const exitCode = await child.exited;
      return { exitCode, standing: asked.filter((path) => existsSync(join(out, path))) };
    }),
  );
}

/** The index and tokens.json of a tree in `namespace` whose tokens.json lists PuniRetired. */
function earlierTree(namespace: string): Readonly<Record<string, string>> {
  return {
    'project/design-system.json': JSON.stringify({ namespace }),
    'project/tokens.json': JSON.stringify({ meta: { components: ['PuniRetired'] } }),
  };
}

const retiredCard = 'project/components/PuniRetired/preview.html';
const builtCard = 'project/components/PuniButton/preview.html';

test('[p20] a rebuild drops retired cards of its own tree and keeps every other file', async () => {
  const seed = { [retiredCard]: 'kept?', 'project/notes.md': 'kept?' };
  const left = await rebuildOver(
    [
      { ...seed, ...earlierTree('PuniUi') },
      { ...seed, ...earlierTree('OtherKit') },
    ],
    [retiredCard, 'project/notes.md', builtCard],
  );
  expect(left).toEqual([
    { exitCode: 0, standing: ['project/notes.md', builtCard] },
    { exitCode: 0, standing: [retiredCard, 'project/notes.md', builtCard] },
  ]);
}, 120_000);

test('[p20] a rebuild keeps a README under components/ of a folder no earlier build wrote', async () => {
  const notes = 'project/components/Guides/README.md';
  const [left] = await rebuildOver(
    [{ ...earlierTree('PuniUi'), [notes]: '# Our guides', [retiredCard]: 'kept?' }],
    [notes, retiredCard, builtCard],
  );
  expect(left).toEqual({ exitCode: 0, standing: [notes, builtCard] });
}, 120_000);

test('[p20] a rebuild over an index that is not JSON builds and leaves that tree alone', async () => {
  const [left] = await rebuildOver(
    [{ ...earlierTree('PuniUi'), 'project/design-system.json': '{ not json', [retiredCard]: '' }],
    [retiredCard, builtCard, 'project/design-system.json'],
  );
  expect(left).toEqual({
    exitCode: 0,
    standing: [retiredCard, builtCard, 'project/design-system.json'],
  });
}, 120_000);

test('[p20] the README lists every design rule of the kit with how it is checked', () => {
  const readme = readOut('project/README.md');
  const lines = readme.split('\n');
  const unexplained = puniDesignRules.filter(({ rule, enforcement }) => {
    const line = lines.find((candidate) => candidate.startsWith(`- ${rule} `)) ?? '';
    return 'judged' in enforcement
      ? !line.endsWith(`Judged in review: ${enforcement.judged}`)
      : !enforcement.checks.every((check) => line.includes(puniDesignChecks[check]));
  });
  expect({
    heading: readme.includes('\n## Design rules\n'),
    unexplained: unexplained.map(({ id }) => id),
    check: readme.includes('`puni dash ui design-check`'),
  }).toEqual({ heading: true, unexplained: [], check: true });
}, 60_000);

test('[p20] puni dash ui design-check finds the trial canvas and every card of the tree clean', () => {
  const project = join(readDesignSystem(), 'project');
  const cards = readdirSync(join(project, 'components'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('preview.html'))
    .map((name) => join(project, 'components', name));
  expect(cards).not.toEqual([]);
  const command = ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-check'];
  const ran = Bun.spawnSync([...command, join(project, 'canvas'), ...cards], {
    cwd: root,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0' },
  });
  expect([ran.exitCode, ran.stdout.toString(), ran.stderr.toString()]).toEqual([
    0,
    `design-check: ${String(cards.length + 2)} canvas files keep every checked design rule\n`,
    '',
  ]);
}, 60_000);
