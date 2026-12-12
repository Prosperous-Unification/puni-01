import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniConfinedMounts } from './bubblewrap.repository';

// What in a Codex home steers later sessions, read-only to a confined one: its configuration,
// hooks and their trust, rules, skills, plugins, and its own repository.
const steering = [
  'config.toml',
  'portable.config.toml',
  'hooks.json',
  '.hook-trust',
  'rules',
  'skills',
  'plugins',
  'packages',
  '.agents',
  '.codex',
  '.git',
  'AGENTS.md',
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
  const readable = [...steering.filter((name) => existsSync(join(home, name))), ...executables];
  return { kept: [home], readable: readable.map((name) => join(home, name)) };
}
