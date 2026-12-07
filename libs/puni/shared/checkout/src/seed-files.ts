import type { PuniRepositoryType } from './registry';

export const seedFiles: Readonly<
  Record<PuniRepositoryType, Readonly<Record<string, 'file' | 'symlink'>>>
> = {
  'system-state': {
    '.gitignore': 'file',
    'AGENTS.md': 'file',
    'CLAUDE.md': 'symlink',
    'README.md': 'file',
    'puni.json': 'file',
  },
  'system-records': { '.gitignore': 'file', 'AGENTS.md': 'file', 'CLAUDE.md': 'symlink' },
};
