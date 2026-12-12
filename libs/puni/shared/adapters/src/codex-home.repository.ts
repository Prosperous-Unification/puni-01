import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniConfinedMounts } from './bubblewrap.repository';

// What in a Codex home steers later sessions, read-only to a confined one: its configuration,
// hooks and their trust, rules, skills, plugins, and its own installation and repository. A file
// or directory that is missing is made empty first, which Codex reads as none, so that a confined
// session cannot create it; the installation and repository are protected only where they exist.
const steering: ReadonlyArray<readonly [string, 'file' | 'directory' | 'existing']> = [
  ['config.toml', 'file'],
  ['portable.config.toml', 'file'],
  ['hooks.json', 'file'],
  ['AGENTS.md', 'file'],
  ['.hook-trust', 'directory'],
  ['rules', 'directory'],
  ['skills', 'directory'],
  ['plugins', 'directory'],
  ['.agents', 'directory'],
  ['.codex', 'directory'],
  ['packages', 'existing'],
  ['.git', 'existing'],
];

// The Codex home of `environment`: CODEX_HOME, else .codex in HOME; none when neither is set.
export function codexHomeOf(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const home = environment['HOME'];
  return environment['CODEX_HOME'] ?? (home === undefined ? undefined : join(home, '.codex'));
}

// A confined Codex writes its state, sessions and login in its home, made if missing, while what
// steers later sessions and every executable file at the top lie over it read-only.
export function codexConfinedMounts(home: string): Omit<PuniConfinedMounts, 'writable'> {
  mkdirSync(home, { recursive: true });
  const executables = readdirSync(home, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (statSync(join(home, entry.name)).mode & 0o111) !== 0)
    .map((entry) => entry.name);
  for (const [name, kind] of steering) {
    const path = join(home, name);
    if (existsSync(path)) continue;
    if (kind === 'file') writeFileSync(path, '');
    if (kind === 'directory') mkdirSync(path);
  }
  const present = steering.map(([name]) => name).filter((name) => existsSync(join(home, name)));
  const readable = [...present, ...executables];
  return { kept: [home], readable: readable.map((name) => join(home, name)) };
}

/** No hooks: the operator's stay out of a round, as `--setting-sources ''` keeps them out of Claude's. */
export const codexRoundFlags = ['--json', '--skip-git-repo-check', '--disable', 'hooks'] as const;
