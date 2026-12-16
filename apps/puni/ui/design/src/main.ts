import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { scrubbedFields } from '@puni-monorepo/shared-failures';
import * as kit from '@puni-monorepo/ui-kit';
import reactPackage from 'react/package.json' with { type: 'json' };
import { PuniUiDesignCommitUnread, PuniUiDesignComponentUnexported } from './failures';
import { buildBundle, buildReact19 } from './scripts';
import { buildBundleStylesheet } from './stylesheet';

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
 * The kit's components in the order of their cards: the component of each examples file of the
 * kit, `components/button.examples.tsx` giving PuniButton.
 */
function listComponents(): readonly { readonly name: string }[] {
  const exported: Readonly<Record<string, unknown>> = kit;
  return Object.keys(kit.examples).map((file) => {
    const stem = /^components\/([a-z0-9-]+)\.examples\.tsx$/u.exec(file)?.[1] ?? file;
    const words = stem.split('-').map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
    const name = `Puni${words.join('')}`;
    if (typeof exported[name] !== 'function') {
      throw new PuniUiDesignComponentUnexported({ details: { file, name } });
    }
    return { name };
  });
}

/**
 * The design app's program: writes PUNI's Design System for Claude Design, the files of its
 * tree under --out, by default dist/apps/puni/ui/design/system, read from the working directory.
 * `puni dash ui design-system` runs it from the repository's root and is the one way to start it;
 * the design-system and build targets run that command.
 *
 * - components/lib/react19.js: React 19, React DOM 19 and its client from the repository's pins,
 *   loaded before the canvas runtime support.js, whose React 18 it keeps from taking the page
 *   (react19.ts says how).
 * - components/bundle.js: the kit as window.PuniUi with the commit it was built from, React taken
 *   from the page; it refuses a page whose React is not the pinned major.
 * - components/bundle.css: kit.css built, then the kit's role colours outside any cascade layer.
 *
 * It takes --out alone and refuses any other option, --title among them.
 */
async function writeDesignSystem(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: 'string', default: 'dist/apps/puni/ui/design/system' } },
  });
  const out = resolve(values.out);
  const header = `/* @ds-bundle: ${JSON.stringify(
    scrubbedFields({ format: 4, namespace: 'PuniUi', components: listComponents() }),
  )} */`;

  const [react19, bundle, stylesheet] = await Promise.all([
    buildReact19(),
    buildBundle({
      header,
      pinnedReactMajor: reactPackage.version.split('.')[0] ?? reactPackage.version,
      commit: readSourceCommit(),
    }),
    buildBundleStylesheet({
      kitCss: join(root, 'libs/puni/ui/kit/src/kit.css'),
      themeCss: join(root, 'libs/puni/ui/kit/src/theme.css'),
      tailwindThemeCss: Bun.resolveSync('tailwindcss/theme.css', root),
    }),
  ]);

  for (const [path, text] of [
    ['components/lib/react19.js', react19],
    ['components/bundle.js', bundle],
    ['components/bundle.css', stylesheet],
  ] as const) {
    const target = join(out, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    console.log(target);
  }
}

await writeDesignSystem();
