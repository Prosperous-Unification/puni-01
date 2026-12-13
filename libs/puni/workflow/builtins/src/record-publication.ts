import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import {
  type PuniPublishOutcome,
  recordNameOf,
  referToRecord,
  type PuniRecordCandidate,
  type PuniRemoteRecords,
  type PuniRecordsRepository,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { blockTask } from '@puni-monorepo/shared-workflow';
import {
  lastValueChannel,
  requireKept,
  type PuniCandidateCheckFinding,
  type PuniClosingSdk,
} from './closing';

export interface PuniRecordPublicationSdk {
  readonly git: {
    readRemoteDestinations(
      root: string,
      remote: string,
    ): PuniOrFailure<{ readonly fetch: readonly string[]; readonly push: readonly string[] }>;
    fetchDefaultBranch(
      root: string,
      remote: string,
    ): PuniOrFailure<{ readonly branch: string; readonly commit: string }>;
    readFullHead(root: string): PuniOrFailure<{ readonly text: string }>;
    commitPaths(
      root: string,
      paths: readonly string[],
      message: string,
    ): PuniOrFailure<{ readonly commit: string }>;
    readCommittedText(
      root: string,
      commit: string,
      path: string,
    ): PuniOrFailure<
      { readonly text: string } | { readonly absent: true } | { readonly irregular: true }
    >;
  };
  readonly remoteRecords: PuniRemoteRecords;
  readonly burokrat: {
    readonly record: Pick<PuniClosingSdk['burokrat']['record'], 'check' | 'publish'>;
  };
}

export function publicationValue<Value extends object>(outcome: PuniOrFailure<Value>): Value {
  if ('failure' in outcome) blockTask(outcome.failure);
  return outcome;
}

export type PuniRecordsOriginGit = Pick<
  PuniRecordPublicationSdk['git'],
  'readRemoteDestinations' | 'fetchDefaultBranch'
>;

/** Pin the single records destination and resolve its default branch before preparing a push. */
export function recordsRepository(
  { git }: { readonly git: PuniRecordsOriginGit },
  root: string,
): PuniRecordsRepository {
  const remote = 'origin';
  const { fetch, push } = publicationValue(git.readRemoteDestinations(root, remote));
  const [destination] = fetch;
  if (
    destination === undefined ||
    fetch.length !== 1 ||
    push.length !== 1 ||
    push[0] !== destination
  ) {
    blockTask('the records origin must fetch from and push to the same single destination');
  }
  const { branch } = publicationValue(git.fetchDefaultBranch(root, remote));
  return { root, remote, destination, branch };
}

export const publicationChannels = {
  recordText: lastValueChannel<string>(),
  repository: lastValueChannel<PuniRecordsRepository>(),
  candidate: lastValueChannel<PuniRecordCandidate>(),
  published: lastValueChannel<Extract<PuniPublishOutcome, { kind: 'published' }>>(),
  checkSummary: lastValueChannel<string>(),
  alsoFound: lastValueChannel<readonly PuniCandidateCheckFinding[]>(),
};

interface PublicationState {
  readonly filed?: { readonly path: string } | undefined;
  readonly recordText?: string | undefined;
  readonly candidate?: PuniRecordCandidate | undefined;
  readonly repository?: PuniRecordsRepository | undefined;
}

function savedRecord(state: PublicationState): PuniSavedRecord {
  return {
    path: requireKept(state.filed, 'filed record').path,
    text: requireKept(state.recordText, 'saved record contents'),
  };
}

interface PuniSavedRecord {
  readonly path: string;
  readonly text: string;
}

function requireSavedRecord(
  git: PuniRecordPublicationSdk['git'],
  root: string,
  commit: string,
  { path, text }: PuniSavedRecord,
): void {
  const held = git.readCommittedText(root, commit, path);
  if ('failure' in held) blockTask(held.failure);
  if (!('text' in held) || held.text !== text)
    blockTask(`the records commit ${commit} does not hold the saved contents of ${path}`);
}

/** Copy the checkpointed bytes into a checkout of the remote tip. A retry can adopt an identical record. */
function prepareRecordCandidate(
  { git, remoteRecords }: PuniRecordPublicationSdk,
  repository: PuniRecordsRepository,
  run: string,
  { path, text }: PuniSavedRecord,
): PuniRecordCandidate {
  return remoteRecords.read(repository.root, (files) => {
    const base = publicationValue(git.readFullHead(files.root)).text;
    const commit =
      files.createFile(path, text) === 'created'
        ? publicationValue(git.commitPaths(files.root, [path], `File ${path}`)).commit
        : base;
    requireSavedRecord(git, files.root, commit, { path, text });
    return {
      outcome: 'filed',
      conflicts: [],
      repository,
      run,
      base,
      commit,
      path,
      record: referToRecord(recordNameOf(path), text),
      predecessors: [],
      inputs: [],
    };
  });
}

/** The push may already have succeeded on an earlier attempt. Check the file at today's default tip. */
function verifyPublishedRecord(
  { git }: PuniRecordPublicationSdk,
  { root, remote, branch }: PuniRecordsRepository,
  { path, text }: PuniSavedRecord,
): void {
  const tip = publicationValue(git.fetchDefaultBranch(root, remote));
  if (tip.branch !== branch)
    blockTask(`the records default branch changed from ${branch} to ${tip.branch}`);
  requireSavedRecord(git, root, tip.commit, { path, text });
}

export async function checkSavedRecord(
  puni: PuniRecordPublicationSdk,
  state: PublicationState,
  env: PuniServiceCallEnv,
) {
  const candidate = prepareRecordCandidate(
    puni,
    requireKept(state.repository, 'records destination'),
    requireKept(env.run, 'run').runId,
    savedRecord(state),
  );
  const { output } = await puni.burokrat.record.check({ input: candidate, env });
  if (output.blocks.length > 0)
    blockTask(output.blocks.map(({ path, message }) => `${path} ${message}`).join('\n'));
  return {
    candidate,
    checkSummary: 'system-records, no findings for the saved record.',
    alsoFound: output.others,
  };
}

export async function publishCheckedRecord(
  puni: PuniRecordPublicationSdk,
  state: PublicationState,
  env: PuniServiceCallEnv,
) {
  const candidate = requireKept(state.candidate, 'checked record candidate');
  const { output } = await puni.burokrat.record.publish({ input: candidate, env });
  if (output.kind === 'moved') return {};
  verifyPublishedRecord(puni, candidate.repository, savedRecord(state));
  return { published: output, recordText: undefined };
}
