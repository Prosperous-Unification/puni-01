import { remedyDefect } from '@puni-monorepo/shared-failures';
import { defineException } from 'application-exception';

export const PuniRegistryMissing = defineException({
  tag: 'puni/shared-checkout/RegistryMissing',
  message: ({ cwd }: { rule: 'repository.root'; path: '.'; cwd: string }) =>
    `no puni.json in ${cwd} or any directory above it; run puni from the system-state repository, which holds puni.json`,
});

export const PuniRegistryInvalid = defineException({
  tag: 'puni/shared-checkout/RegistryInvalid',
  message: ({
    file,
    problem,
  }: {
    rule: 'repository.config';
    path: 'puni.json';
    file: string;
    problem: string;
  }) => `${file} ${problem}`,
});

export const PuniRulesPinAhead = defineException({
  tag: 'puni/shared-checkout/RulesPinAhead',
  message: ({ pin, latest, version }: { pin: number; latest: number; version: string }) =>
    `puni.json pins rules version ${String(pin)}, but puni ${version} knows only up to rules version ${String(latest)}; upgrade puni`,
});

export const PuniCheckoutMissing = defineException({
  tag: 'puni/shared-checkout/CheckoutMissing',
  message: ({
    type,
    root,
    url,
  }: {
    rule: 'repository.checkout';
    path: '.';
    type: string;
    root: string;
    url: string;
  }) => `the ${type} repository is not checked out at ${root}; clone ${url} there`,
});

export const PuniCheckoutUnlistable = defineException({
  tag: 'puni/shared-checkout/CheckoutUnlistable',
  message: ({ reason }: { rule: 'repository.git'; path: '.'; reason: string }) => reason,
});

export const PuniCommitsUnlistable = defineException({
  tag: 'puni/shared-checkout/CommitsUnlistable',
  message: ({
    range,
    reason,
  }: {
    rule: 'repository.git';
    path: '.';
    range: string;
    reason: string;
  }) => `the commits of ${range} cannot be listed: ${reason}`,
});

export const PuniHeadCommitUnreadable = defineException({
  tag: 'puni/shared-checkout/HeadCommitUnreadable',
  message: ({
    root,
    reason,
  }: {
    rule: 'repository.git';
    path: '.';
    root: string;
    reason: string;
  }) => `the HEAD commit of ${root} cannot be read: ${reason}`,
});

export const PuniProjectNameShared = defineException({
  tag: 'puni/shared-checkout/ProjectNameShared',
  message: ({
    name,
    first,
    second,
  }: {
    rule: 'repository.projects';
    path: string;
    name: string;
    first: string;
    second: string;
  }) => `project ${name} is named by both ${first}/project.json and ${second}/project.json`,
});

export const PuniRootProjectMissing = defineException<
  'puni/shared-checkout/RootProjectMissing',
  { rule: 'repository.projects'; path: 'project.json' }
>({
  tag: 'puni/shared-checkout/RootProjectMissing',
  message: () =>
    'is missing: --project needs a root project that owns every file no other project owns',
});

export const checkoutDefects = [
  remedyDefect(
    PuniRegistryMissing,
    () => 'run puni from the system-state repository or a directory in it',
  ),
  remedyDefect(
    PuniRegistryInvalid,
    () =>
      'correct puni.json as the message says: this-repo-type, rules-version (the rules version), all-repos listing every type once, and optionally this-repo-partition-read-when (each partition path to its purpose) and keys starting x-',
  ),
  remedyDefect(PuniCheckoutMissing, ({ url, root }) => `clone it: git clone ${url} ${root}`),
  remedyDefect(
    PuniCheckoutUnlistable,
    () =>
      'make `git ls-files` succeed in the repository: resolve what git reports, such as unmerged entries, then rerun',
  ),
  remedyDefect(
    PuniCommitsUnlistable,
    ({ range }) => `make \`git log ${range}\` succeed in the repository, then rerun`,
  ),
  remedyDefect(
    PuniHeadCommitUnreadable,
    ({ root }) => `commit in ${root} so that HEAD names a commit, then rerun`,
  ),
  remedyDefect(
    PuniProjectNameShared,
    ({ second }) => `rename the project in ${second}/project.json; every project name is unique`,
  ),
  remedyDefect(
    PuniRootProjectMissing,
    () => 'add a project.json at the root naming the root project',
  ),
] as const;

export const PuniProjectUnknown = defineException({
  tag: 'puni/shared-checkout/ProjectUnknown',
  message: ({ name, known }: { name: string; known: string }) =>
    `no project named ${name}; the projects are ${known}`,
});

export const PuniCheckoutPathRefused = defineException({
  tag: 'puni/shared-checkout/CheckoutPathRefused',
  message: ({ path, reason }: { path: string; reason: string }) => `${path}: ${reason}`,
});

export const PuniCheckoutRootRefused = defineException({
  tag: 'puni/shared-checkout/CheckoutRootRefused',
  message: ({ root, reason }: { root: string; reason: string }) => `${root} ${reason}`,
});

export const PuniRevisionUnknown = defineException({
  tag: 'puni/shared-checkout/RevisionUnknown',
  message: ({ revision }: { revision: string }) =>
    `${revision} names no commit of the repository; fetch it, or name a commit that exists`,
});

export const PuniStagedTextUnreadable = defineException({
  tag: 'puni/shared-checkout/StagedTextUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `the staged text of ${path} cannot be read: ${reason}`,
});

export const PuniFileUnreadable = defineException({
  tag: 'puni/shared-checkout/FileUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) => `cannot read ${path}: ${reason}`,
});

export const PuniSourceUnreadable = defineException({
  tag: 'puni/shared-checkout/SourceUnreadable',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniSourceReaderUnusable = defineException({
  tag: 'puni/shared-checkout/SourceReaderBroken',
  message: ({ reader, problem }: { reader: string; problem: string }) =>
    `the ${reader} source reader cannot read: ${problem}; reinstall puni with its dependencies`,
});

export const PuniSourceReaderFailed = defineException({
  tag: 'puni/shared-checkout/SourceReaderFailed',
  message: ({ reader, problem }: { reader: string; problem: string }) =>
    `the ${reader} source reader failed: ${problem}`,
});

export const PuniSourceReaderFailedOnFile = defineException({
  tag: 'puni/shared-checkout/SourceReadingFailed',
  message: ({ path, reader, problem }: { path: string; reader: string; problem: string }) =>
    `the ${reader} source reader failed reading ${path}: ${problem}; this is a defect of puni: report it with that file`,
});

export const PuniSourceReadersOverlap = defineException({
  tag: 'puni/shared-checkout/SourceReadersOverlap',
  message: ({ extension }: { extension: string }) =>
    `two source readers read ${extension}; compose one reader per extension`,
});

export const PuniMapInconsistent = defineException({
  tag: 'puni/shared-checkout/MapInconsistent',
  message: ({ reason }: { reason: string }) => reason,
});
