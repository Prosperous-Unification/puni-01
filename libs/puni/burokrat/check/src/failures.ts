import { defineException } from 'application-exception';

/** A scoping option given while judging a repository other than `system-state`: a refused command line. */
export const PuniProjectScopeRefused = defineException({
  tag: 'puni/burokrat-check/ProjectScopeRefused',
  message: ({ option, type }: { option: string; type: string }) =>
    `${option} needs the system-state repository; ${type} is judged whole`,
});

/** More than one of the options choosing what a check judges: a refused command line. */
export const PuniScopeOptionsConflict = defineException({
  tag: 'puni/burokrat-check/ScopeOptionsConflict',
  message: ({ options }: { options: readonly string[] }) =>
    `${options.join(' and ')} each choose what to judge; give at most one`,
});

/** A `--commits` value that is not one range `<base>..<head>`: a refused command line. */
export const PuniCommitRangeRefused = defineException({
  tag: 'puni/burokrat-check/CommitRangeRefused',
  message: ({ range }: { range: string }) =>
    `--commits ${JSON.stringify(range)} is not a range <base>..<head> of two revisions`,
});

/** `--merged` without `--commits`, the range it describes: a refused command line. */
export const PuniMergedNeedsCommits = defineException({
  tag: 'puni/burokrat-check/MergedNeedsCommits',
  message: '--merged describes the range of --commits; give it with --commits',
});
