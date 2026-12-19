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
import { PuniBuildStepFailed } from './failures';

/** The run a build's records publication names; a call made outside a run cannot publish one. */
function publishingRunOf(env: PuniServiceCallEnv): string {
  const run = env.run?.runId;
  if (run === undefined) {
    throw new PuniBuildStepFailed({
      details: {
        reason: 'the build publishes records only inside a run, and this call names none',
      },
    });
  }
  return run;
}

/** Commits `paths` as one commit whose message names the build's run in a `Puni-Run` trailer. */
export type PuniRunCommit = (
  root: string,
  paths: readonly string[],
  message: string,
  publication: { readonly run: string },
) => Promise<void>;

/** Commits and pushes a build's status move as one commit naming the build's run. */
export async function publishStatusMove(
  git: { readonly commit: PuniRunCommit; push(root: string): Promise<void> },
  root: string,
  moved: { readonly from: string; readonly path: string },
  status: string,
  env: PuniServiceCallEnv,
): Promise<void> {
  await git.commit(root, [moved.from, moved.path], `Move ${moved.path} to ${status}`, {
    run: publishingRunOf(env),
  });
  await git.push(root);
}

/** What publishing a run's checked record needs; `git` names that run on the commit it files. */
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
    /** Its message names the run the record is published for in a `Puni-Run` trailer. */
    commitPaths(
      root: string,
      paths: readonly string[],
      message: string,
      publication: { readonly run: string },
    ): PuniOrFailure<{ readonly commit: string }>;
    readCommittedText(
      root: string,
      commit: string,
      path: string,
    ): PuniOrFailure<
      { readonly text: string } | { readonly absent: true } | { readonly irregular: true }
    >;
    /** The runs a commit's `Puni-Run` trailers name: a handed-over candidate's must name its run. */
    listCommitRuns(
      root: string,
      commit: string,
    ): PuniOrFailure<{ readonly runs: readonly string[] }>;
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
        ? publicationValue(git.commitPaths(files.root, [path], `File ${path}`, { run })).commit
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

/** Prepares the saved record's commit under `run`, then has burokrat check that exact commit. */
async function prepareCheckedCandidate(
  puni: PuniRecordPublicationSdk,
  repository: PuniRecordsRepository,
  run: string,
  saved: PuniSavedRecord,
  env: PuniServiceCallEnv,
) {
  const candidate = prepareRecordCandidate(puni, repository, run, saved);
  const { output } = await puni.burokrat.record.check({ input: candidate, env });
  if (output.blocks.length > 0)
    blockTask(output.blocks.map(({ path, message }) => `${path} ${message}`).join('\n'));
  return { candidate, alsoFound: output.others };
}

export async function checkSavedRecord(
  puni: PuniRecordPublicationSdk,
  state: PublicationState,
  env: PuniServiceCallEnv,
) {
  const { candidate, alsoFound } = await prepareCheckedCandidate(
    puni,
    requireKept(state.repository, 'records destination'),
    requireKept(env.run, 'run').runId,
    savedRecord(state),
    env,
  );
  return {
    candidate,
    checkSummary: 'system-records, no findings for the saved record.',
    alsoFound,
  };
}

/**
 * Whether the commit `candidate` adds names its run in a `Puni-Run` trailer. One a run started by
 * an earlier CLI checked was committed with none; a candidate adopting a record already at the tip
 * adds no commit.
 */
function candidateNamesItsRun(
  { git }: PuniRecordPublicationSdk,
  { repository, base, commit, run }: PuniRecordCandidate,
): boolean {
  if (commit === base) return true;
  const named = git.listCommitRuns(repository.root, commit);
  if ('failure' in named) blockTask(named.failure);
  return named.runs.includes(run);
}

/**
 * Publishes the checked candidate. One whose commit does not name its run, as an earlier CLI's
 * check hands over, is prepared again under that run and checked at the exact commit that carries
 * the trailer, so the commit checked is the one published; a blocking finding publishes nothing.
 */
export async function publishCheckedRecord(
  puni: PuniRecordPublicationSdk,
  state: PublicationState,
  env: PuniServiceCallEnv,
) {
  const kept = requireKept(state.candidate, 'checked record candidate');
  const saved = savedRecord(state);
  const candidate = candidateNamesItsRun(puni, kept)
    ? kept
    : (await prepareCheckedCandidate(puni, kept.repository, kept.run, saved, env)).candidate;
  const { output } = await puni.burokrat.record.publish({ input: candidate, env });
  if (output.kind === 'moved') return {};
  verifyPublishedRecord(puni, candidate.repository, saved);
  return { published: output, recordText: undefined };
}
