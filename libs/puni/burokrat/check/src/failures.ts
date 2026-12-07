import { defineException } from 'application-exception';

export const PuniProjectScopeRefused = defineException({
  tag: 'puni/burokrat-check/ProjectScopeRefused',
  message: ({ option, type }: { option: string; type: string }) =>
    `${option} needs the system-state repository; ${type} is judged whole`,
});

export const PuniScopeOptionsConflict = defineException({
  tag: 'puni/burokrat-check/ScopeOptionsConflict',
  message: ({ options }: { options: readonly string[] }) =>
    `${options.join(' and ')} each choose what to judge; give at most one`,
});

export const PuniCommitRangeRefused = defineException({
  tag: 'puni/burokrat-check/CommitRangeRefused',
  message: ({ range }: { range: string }) =>
    `--commits ${JSON.stringify(range)} is not a range <base>..<head> of two revisions`,
});

export const PuniMergedNeedsCommits = defineException({
  tag: 'puni/burokrat-check/MergedNeedsCommits',
  message: '--merged describes the range of --commits; give it with --commits',
});
