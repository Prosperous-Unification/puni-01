import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isSyntaxError, scrubbedFields } from '@puni-monorepo/shared-failures';
import * as kit from '@puni-monorepo/ui-kit';
import reactDomPackage from 'react-dom/package.json' with { type: 'json' };
import reactPackage from 'react/package.json' with { type: 'json' };
import { readKitComponents } from './component-cards';
import { PuniUiDesignCommitUnread } from './failures';
import { overridesVariable, type PuniOverridableFile, readOverrides } from './overrides';
import { buildBundle, buildReact19 } from './scripts';
import { buildBundleStylesheet } from './stylesheet';
import { sourceRef, systemTreeFiles } from './system-tree';
import { leftOutReport, tokensFile, tokensStylesheet } from './tokens-file';

/** The repository's root, five directories above this file. */
const root = resolve(import.meta.dir, '../../../../..');

/** The commit the tree is built from. */
function readSourceCommit(): string {
  const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root });
  if (git.exitCode !== 0) {
    throw new PuniUiDesignCommitUnread({ details: { stderr: git.stderr.toString() } });
  }
  return git.stdout.toString().trim();
}

/**
 * The design app's program: writes PUNI's Design System for Claude Design under --out, by default
 * dist/apps/puni/ui/design/system, read from the working directory, titled --title, PUNI UI by
 * default. `puni dash ui design-system` runs it from the repository's root, passing --title and
 * --out on, and is the one way to start it; the design-system and build targets run that command.
 *
 * The system's files stand under project/, as Claude Design's format places them:
 * - components/lib/react19.js: React 19, React DOM 19 and its client from the repository's pins,
 *   loaded before the canvas runtime support.js, whose React 18 it keeps from taking the page
 *   (react19.ts says how).
 * - components/bundle.js: the kit as window.PuniUi with the commit it was built from, React taken
 *   from the page; it refuses a page whose React is not the pinned major.
 * - components/bundle.css: kit.css built, then the kit's role colours outside any cascade layer.
 * - tokens.json and tokens.css from the kit's theme through readPuniTokens (tokens-file.ts).
 * - for each component of the kit, in the order of its exports, its card and its README, and
 *   components/index.d.ts with every Props declaration, all read from the kit's source by
 *   componentDocs (component-cards.ts); a component without JSDoc, Props or examples stops the
 *   build naming it. bundle.js's header lists the same components.
 * - design-system.json, README.md, components/lib/react-dom.js, and under canvas/ the head lines
 *   and the probe artboard of a trial canvas (system-tree.ts).
 *
 * The title is the name the tree gives itself wherever it gives one: design-system.json's title,
 * tokens.json's name, line 1 of tokens.css and the README's heading. The namespace stays PuniUi
 * and tokens.json's meta names puni-01, whatever the title. Every file is built in memory first and
 * every check runs on it, Claude Design's caps on each file's bytes as written among them, so a
 * failing check writes nothing. The tokens tokens.json leaves out are printed with why, and a
 * token in a unit Claude Design cannot read is one of them, never a failure.
 *
 * The directory PUNI_UI_DESIGN_OVERRIDES names, when set, holds files that stand in for the theme
 * and for the files the command builds (overrides.ts), so that a build is tried on other inputs,
 * as the tests try each cap and an unreadable value, without a change to the repository.
 */
async function writeDesignSystem(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'dist/apps/puni/ui/design/system' },
      title: { type: 'string', default: 'PUNI UI' },
    },
  });
  const out = resolve(values.out);
  const { title } = values;
  const components = await readKitComponents({
    kitSource: join(root, 'libs/puni/ui/kit/src'),
    kitExports: kit,
    listedExamples: Object.keys(kit.examples),
  });
  const commit = readSourceCommit();
  const header = `/* @ds-bundle: ${JSON.stringify(
    scrubbedFields({
      format: 4,
      namespace: 'PuniUi',
      components: components.map(({ name }) => ({ name })),
    }),
  )} */`;
  const overrides = readOverrides(process.env[overridesVariable]);
  /** The text of the override of `file`, or undefined when none stands in for it. */
  const readOverride = (file: PuniOverridableFile) => {
    const path = overrides.get(file);
    return path === undefined ? undefined : readFileSync(path, 'utf8');
  };
  const themeCss = overrides.get('theme.css') ?? join(root, 'libs/puni/ui/kit/src/theme.css');
  const tailwindThemeCss = Bun.resolveSync('tailwindcss/theme.css', root);
  const tokens = kit.readPuniTokens({
    theme: readFileSync(themeCss, 'utf8'),
    defaults: readFileSync(tailwindThemeCss, 'utf8'),
  });
  const at = new Date().toISOString();
  const { json: tokensJson, leftOut } = tokensFile({
    title,
    tokens,
    meta: {
      source: 'github',
      repo: 'Prosperous-Unification/puni-01',
      ref: sourceRef(commit),
      package: 'libs/puni/ui/kit',
      paths: { tokens: ['src/theme.css'] },
      components: components.map(({ name }) => name),
      synced: at.slice(0, 10),
    },
  });
  const [react19, bundle, stylesheet] = await Promise.all([
    buildReact19(),
    buildBundle({
      header,
      pinnedReactMajor: reactPackage.version.split('.')[0] ?? reactPackage.version,
      commit,
    }),
    buildBundleStylesheet({
      kitCss: join(root, 'libs/puni/ui/kit/src/kit.css'),
      themeCss,
      tailwindThemeCss,
    }),
  ]);
  const files = systemTreeFiles({
    source: {
      title,
      namespace: 'PuniUi',
      commit,
      reactVersion: reactPackage.version,
      reactDomVersion: reactDomPackage.version,
      components,
      leftOut,
      at,
    },
    tokensJson,
    tokensCss: tokensStylesheet({ title, tokens }),
    built: new Map([
      ['components/lib/react19.js', readOverride('components/lib/react19.js') ?? react19],
      ['components/bundle.js', readOverride('components/bundle.js') ?? bundle],
      ['components/bundle.css', readOverride('components/bundle.css') ?? stylesheet],
    ]),
  });

  removeRetiredCards({ out, current: components.map(({ name }) => name) });
  for (const [path, text] of files) {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    console.log(target);
  }
  for (const line of leftOutReport(leftOut)) console.log(line);
}

/**
 * What the JSON file at `path` holds; undefined when there is no such file or it holds no JSON,
 * which marks a tree this command did not write.
 */
function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed;
  } catch (cause) {
    if (isSyntaxError(cause)) return undefined;
    throw cause;
  }
}

/** The components tokens.json's meta lists in the tree under `out`; none when it lists none. */
function readBuiltComponents(out: string): readonly string[] {
  const tokens = readJson(join(out, 'project/tokens.json'));
  if (typeof tokens !== 'object' || tokens === null || !('meta' in tokens)) return [];
  const { meta } = tokens;
  if (typeof meta !== 'object' || meta === null || !('components' in meta)) return [];
  const { components } = meta;
  return Array.isArray(components)
    ? components.filter((name): name is string => typeof name === 'string')
    : [];
}

/**
 * Removes the card and README of each component a tree built before by this command holds and the
 * kit no longer exports, so a retired card does not survive beside the current ones. Only a tree
 * whose index, read as JSON, names the PuniUi namespace is touched, and in it only the folders of
 * components its tokens.json lists, which this command wrote, and only those two files of each:
 * whatever else stands in --out is left as it is.
 */
function removeRetiredCards({ out, current }: { out: string; current: readonly string[] }): void {
  const index = readJson(join(out, 'project/design-system.json'));
  if (typeof index !== 'object' || index === null || !('namespace' in index)) return;
  if (index.namespace !== 'PuniUi') return;
  for (const name of readBuiltComponents(out)) {
    if (current.includes(name) || !/^[\w$]+$/u.test(name)) continue;
    const retired = join(out, 'project/components', name);
    if (!existsSync(retired)) continue;
    for (const file of ['preview.html', 'README.md']) rmSync(join(retired, file), { force: true });
    if (readdirSync(retired).length === 0) rmSync(retired, { recursive: true });
  }
}

await writeDesignSystem();
