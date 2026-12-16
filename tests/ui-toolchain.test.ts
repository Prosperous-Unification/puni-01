import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const kit = 'libs/puni/ui/kit';

/** The packages of the UI kit, which the published CLI's manifest must not copy. */
const uiPackages = [
  ...['react', 'react-dom', '@types/react', '@types/react-dom', 'radix-ui'],
  ...['class-variance-authority', 'clsx', 'tailwind-merge', 'shadcn'],
];

const exactVersion = /^\d+\.\d+\.\d+$/u;

function readManifest(): Record<'dependencies' | 'devDependencies', Record<string, string>> {
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const field = (name: string): Record<string, string> => {
    const packages =
      typeof manifest === 'object' && manifest !== null && name in manifest
        ? (manifest as Record<string, unknown>)[name]
        : {};
    return packages as Record<string, string>;
  };
  return { dependencies: field('dependencies'), devDependencies: field('devDependencies') };
}

/** Each version of `name` that bun.lock resolves, at the root or under any package. */
function readLockedVersions(name: string): readonly string[] {
  const lock = readFileSync(join(root, 'bun.lock'), 'utf8');
  const entry = new RegExp(`^\\s*"(?:[^"]+/)?${name}": \\["${name}@([^"]+)"`, 'gmu');
  return [...lock.matchAll(entry)].map(([, version]) => version ?? '');
}

test('[p20] UI packages are exact devDependencies, never dependencies', () => {
  const { dependencies, devDependencies } = readManifest();
  expect(
    uiPackages.map((name) => [
      name,
      exactVersion.test(devDependencies[name] ?? ''),
      Object.hasOwn(dependencies, name),
    ]),
  ).toEqual(uiPackages.map((name) => [name, true, false]));
});

test('[p10] the kit stands on the one React and React DOM locked, both 19', () => {
  for (const path of [`${kit}/project.json`, `${kit}/src/index.ts`]) {
    expect([path, existsSync(join(root, path))]).toEqual([path, true]);
  }
  const { devDependencies } = readManifest();
  for (const name of ['react', 'react-dom']) {
    const pinned = devDependencies[name] ?? '';
    expect([name, pinned, /^19\.\d+\.\d+$/u.test(pinned)]).toEqual([name, pinned, true]);
    expect([name, readLockedVersions(name)]).toEqual([name, [pinned]]);
  }
});

/** The kit's one module that imports lucide-react, re-exporting each icon the kit uses. */
const iconsFile = `${kit}/src/icons.ts`;

test("[p20] the kit's icons come from lucide-react, an exact devDependency", () => {
  // On the base of the leaf that added them, the kit had no icons file.
  expect([iconsFile, existsSync(join(root, iconsFile))]).toEqual([iconsFile, true]);
  const icons = readFileSync(join(root, iconsFile), 'utf8');
  const modules = [...icons.matchAll(/\bfrom '([^']+)'/gu)].map(([, name]) => name);
  expect(modules).not.toEqual([]);
  expect(new Set(modules)).toEqual(new Set(['lucide-react']));
  const { dependencies, devDependencies } = readManifest();
  const pinned = devDependencies['lucide-react'] ?? '';
  expect(['lucide-react', pinned, exactVersion.test(pinned)]).toEqual([
    'lucide-react',
    pinned,
    true,
  ]);
  expect(Object.hasOwn(dependencies, 'lucide-react')).toBe(false);
  expect(readLockedVersions('lucide-react')).toEqual([pinned]);

  // Exactly the icons the kit's own files use, the index and tests left out, and no more.
  const exported = [...icons.matchAll(/\bas (Puni\w+)/gu)].map(([, name]) => name ?? '');
  const source = join(root, kit, 'src');
  const users = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter(
      (name) => /\.tsx?$/u.test(name) && !/(?:^icons|^index|\.test(?:-host)?)\.tsx?$/u.test(name),
    )
    .map((name) => readFileSync(join(source, name), 'utf8'));
  expect(exported).not.toEqual([]);
  expect(
    exported.filter((name) => !users.some((text) => new RegExp(`\\b${name}\\b`, 'u').test(text))),
  ).toEqual([]);
});

/** The browser tests' packages: the one Playwright, the library, and axe's binding to it. */
const browserTestPackages = ['@axe-core/playwright', 'playwright'];

test("[p20] axe's Playwright binding and the one Playwright are exact devDependencies", () => {
  const { dependencies, devDependencies } = readManifest();
  expect(
    browserTestPackages.map((name) => [
      name,
      exactVersion.test(devDependencies[name] ?? ''),
      Object.hasOwn(dependencies, name),
    ]),
  ).toEqual(browserTestPackages.map((name) => [name, true, false]));
  // Playwright's other packages would bring a second copy of it; the library alone is pinned.
  const others = ['playwright-core', '@playwright/test'];
  expect(others.filter((name) => name in dependencies || name in devDependencies)).toEqual([]);
  expect(readLockedVersions('playwright-core')).toEqual([devDependencies['playwright'] ?? '']);
});

/**
 * Tailwind's packages: the one the stylesheets import, whose default theme the compiler reads, the
 * compiler and its scanner. They must be one version, as the compiler takes its defaults from the
 * tailwindcss package beside it.
 */
const tailwindPackages = ['tailwindcss', '@tailwindcss/node', '@tailwindcss/oxide'];

/**
 * The Bun plugin, whose optional peer, the npm package named bun, is a stub after an install with
 * --ignore-scripts that takes the place of the real Bun.
 */
const refusedTailwindPackage = 'bun-plugin-tailwind';

/** The custom properties `css` declares, read by a pattern. */
function readDeclaredNames(css: string): readonly string[] {
  return [...css.matchAll(/(?<![\w-])(--[\w-]+)\s*:/gu)].map(([, name = '']) => name);
}

test("[p20] one Tailwind builds the kit's CSS and supplies its defaults", async () => {
  const { dependencies, devDependencies } = readManifest();
  expect(
    tailwindPackages.map((name) => [
      name,
      exactVersion.test(devDependencies[name] ?? ''),
      Object.hasOwn(dependencies, name),
    ]),
  ).toEqual(tailwindPackages.map((name) => [name, true, false]));
  expect([
    refusedTailwindPackage,
    refusedTailwindPackage in dependencies || refusedTailwindPackage in devDependencies,
    readLockedVersions(refusedTailwindPackage),
  ]).toEqual([refusedTailwindPackage, false, []]);
  const pinned = devDependencies['tailwindcss'] ?? '';
  expect(
    tailwindPackages.map((name) => [name, devDependencies[name], readLockedVersions(name)]),
  ).toEqual(tailwindPackages.map((name) => [name, pinned, [pinned]]));
  // The compiler writes its version into the CSS unless NODE_ENV is test, as bun test sets it.
  const child = Bun.spawn(
    [process.execPath, join(root, kit, 'src/stylesheet.test-host.ts'), `${kit}/src/kit.css`],
    { cwd: root, env: { ...process.env, NODE_ENV: 'production' }, stdout: 'pipe', stderr: 'pipe' },
  );
  const [css, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ code, errors: code === 0 ? '' : errors }).toEqual({ code: 0, errors: '' });
  const compiler = /\btailwindcss v(\S+)/u.exec(css)?.[1];
  expect({ compiler, pinned }).toEqual({ compiler: pinned, pinned });
  // A default the kit's theme does not set comes from the package's theme.
  const defaults = readDeclaredNames(
    readFileSync(Bun.resolveSync('tailwindcss/theme.css', root), 'utf8'),
  );
  const own = readDeclaredNames(readFileSync(join(root, kit, 'src/theme.css'), 'utf8'));
  const supplied = readDeclaredNames(css).filter(
    (name) => defaults.includes(name) && !own.includes(name),
  );
  expect(supplied).not.toEqual([]);
}, 60_000);
