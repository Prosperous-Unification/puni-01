import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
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
