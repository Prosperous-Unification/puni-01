import { afterAll, beforeAll } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  gitCallerConfigEnvUnset,
  gitRepositoryPointerEnvUnset,
} from '@puni-monorepo/shared-adapters';
import { PuniFixtureGitFailed } from './failures';

export const fixtureRemotes = {
  'system-state': 'https://github.com/acme/demo',
  'system-records': 'https://github.com/acme/demo-records',
} as const;

export function writeRepositoryFile(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export interface PuniFixtureProjectMetadata {
  readonly readWhen?: string | undefined;
  readonly readFirst?: string | undefined;
  readonly index?: readonly string[] | undefined;
}

export function writeProject(
  root: string,
  directory: string,
  name: string,
  metadata: PuniFixtureProjectMetadata,
  scope = 'app',
): void {
  const run = (command: string) => ({ executor: 'nx:run-commands', options: { command } });
  const targets = {
    test: run('bun test src --timeout=20000'),
    lint: run(`bunx eslint ${directory}/src`),
    typecheck: run(`bunx tsc --noEmit -p ${directory}/tsconfig.json`),
  };
  writeRepositoryFile(
    root,
    `${directory}/project.json`,
    JSON.stringify({ name, projectType: 'library', tags: [`scope:${scope}`], metadata, targets }),
  );
  writeRepositoryFile(root, `${directory}/tsconfig.json`, JSON.stringify({ include: ['src'] }));
  writeRepositoryFile(root, `${directory}/src/index.ts`, 'export {};\n');
}

/**
 * What a fixture's git runs with, laid over `process.env`: neither the host's configuration, nor
 * the configuration or repository the caller's environment names (a run sandbox names its hooks
 * there), and the C locale.
 */
export const fixtureGitEnv = {
  ...gitRepositoryPointerEnvUnset,
  ...gitCallerConfigEnvUnset,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
} as const;

/**
 * Unsets, from `process.env` for the calling test file, the git configuration the caller's
 * environment carries, so what the tested code runs in-process reads only the fixture's own
 * configuration too; the values come back after the file.
 */
export function ignoreCallerGitConfig(): void {
  const names = Object.keys(gitCallerConfigEnvUnset);
  const inherited = new Map(names.map((name) => [name, process.env[name]]));
  beforeAll(() => {
    for (const name of names) Reflect.deleteProperty(process.env, name);
  });
  afterAll(() => {
    for (const [name, value] of inherited) if (value !== undefined) process.env[name] = value;
  });
}

export function runGit(root: string, args: readonly string[]): void {
  const child = Bun.spawnSync(['git', ...args], {
    cwd: root,
    env: { ...process.env, ...fixtureGitEnv },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) {
    throw new PuniFixtureGitFailed({ details: { args, stderr: child.stderr.toString() } });
  }
}
