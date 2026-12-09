import { defineException } from 'application-exception';

export const PuniFixtureGitFailed = defineException({
  tag: 'puni/shared-testing/FixtureGitFailed',
  message: ({ args, stderr }: { args: readonly string[]; stderr: string }) =>
    `git ${args.join(' ')}: ${stderr}`,
});

export const PuniScratchRemovalRefused = defineException({
  tag: 'puni/shared-testing/ScratchRemovalRefused',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `refused to remove ${JSON.stringify(path)}: ${reason}`,
});

export const PuniScratchPrefixRefused = defineException({
  tag: 'puni/shared-testing/ScratchPrefixRefused',
  message: ({ prefix }: { prefix: string }) =>
    `refused the scratch directory prefix ${JSON.stringify(prefix)}: it holds a separator or \`..\``,
});

export const PuniTemporaryDirectoryUnresolved = defineException({
  tag: 'puni/shared-testing/TemporaryDirectoryUnresolved',
  message: ({ temporaryDirectory, reason }: { temporaryDirectory: string; reason: string }) =>
    `the temporary directory ${JSON.stringify(temporaryDirectory)} cannot be resolved: ${reason}`,
});

/** Stands in for a Node file system error: `errnoOf` of shared-failures reads its `code`. */
export const PuniMemoryFileFailed = defineException({
  tag: 'puni/shared-testing/MemoryFileFailed',
  message: ({ code, path }: { code: string; path: string }) => `${code}: ${path}`,
});
