import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  recordPlaceOf,
  repositoryNameOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import {
  changesToMake,
  hostPathIn,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  takeChecks,
  verifyInput,
  verifyReplySchema,
} from '@puni-monorepo/shared-points';
import {
  authorOf,
  formatRecordPoints,
  readRecordBody,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
  isRecordRefusal,
  isRecordValuesRefusal,
} from '@puni-monorepo/shared-records';
import { refuseCall, type PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { blockTask, createAgentTask, createTask } from '@puni-monorepo/shared-workflow';
import { requireKept } from './closing';
import {
  performPoints,
  type PuniWorkflowPointState,
  type PuniWorkflowPointUpdate,
} from './point-tasks';
import type { PuniRecordTaskValues } from './record-task';
import { PuniReviewRefused } from './failures';

/** A stress result uses the remote records view to choose a path for its research record. */
export interface PuniStressSdk {
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly fileSystem: { exists(path: string): boolean };
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly remoteRecords: PuniRemoteRecords;
}

export interface PuniRepositoryPlace {
  readonly name: 'code' | 'records';
  readonly root: string;
}

export function repositoryPlaces(
  registry: PuniRepositoryRegistryResource,
  { workspace }: PuniServiceCallEnv,
): readonly PuniRepositoryPlace[] {
  const found = registry.locate(workspace.root);
  const state = registry.resolve(found, 'system-state');
  const records = registry.resolve(found, 'system-records');
  const name = repositoryNameOf(found.registry.repos['system-state']);
  return [
    { name: 'code', root: state.root },
    { name: 'records', root: records.root },
    { name: 'code', root: join(dirname(records.root), name) },
  ];
}

/** `/`, `./` and `../` start a path only where it or its directory exists ("/login is slow" is none); `~/` always does. */
export function recordedSubject(
  subject: string,
  places: readonly PuniRepositoryPlace[],
  exists: (path: string) => boolean,
): { readonly text: string } | { readonly problem: string } {
  const problem =
    'the input subject names a path of this host that is in neither the code repository nor the records repository; give its text, or a path in one of them';
  const text = subject.trim();
  if (text.startsWith('~/')) return { problem };
  const path = resolve(places[0]?.root ?? '/', text);
  const isThere = () => exists(path) || (dirname(path) !== '/' && exists(dirname(path)));
  if (/^\.{0,2}\/[^\n]*$/u.test(text) && isThere()) {
    for (const { name, root } of places) {
      const way = relative(root, path);
      if (way === '..' || way.startsWith('../') || isAbsolute(way)) continue;
      return { text: `${name}: ${way === '' ? '.' : way}` };
    }
    return { problem };
  }
  return places.some(({ root }) => hostPathIn([subject], root) !== undefined)
    ? { problem }
    : { text: subject };
}

export type PuniStressSubject = string | { readonly record: string; readonly body: string };

const recordsPrefix = 'records: ';

export function readStressRecord(
  subject: string,
  places: readonly PuniRepositoryPlace[],
  checkoutFiles: PuniCheckoutFilesResource,
): Exclude<PuniStressSubject, string> | undefined {
  const path = subject.startsWith(recordsPrefix) ? subject.slice(recordsPrefix.length) : subject;
  const record = recordPlaceOf(path);
  if (path === subject && record === undefined) return undefined;
  const root = places.find(({ name }) => name === 'records')?.root;
  const refuse = (problem: string): never => {
    throw new PuniReviewRefused({ details: { reason: `the records file ${path} ${problem}` } });
  };
  if (root === undefined || record === undefined || !path.endsWith('.md')) {
    return refuse('must name a Markdown record by its path in the records repository');
  }
  const files = checkoutFiles.open(root, 'system-records');
  const parents = dirname(path).split('/');
  if (
    parents.some(
      (_, index) => files.describe(parents.slice(0, index + 1).join('/')) !== 'directory',
    ) ||
    files.describe(path) !== 'file'
  ) {
    return refuse('must be a regular file under real directories');
  }
  const body = readRecordBody(files.readText(path));
  return body === undefined ? refuse('has no readable record body') : { record: path, body };
}

/** The report names its originating run so the saved result remains traceable after retry. */
export function stressBody(
  title: string,
  subject: PuniStressSubject,
  report: string,
  points: readonly PuniWorkflowPoint[],
  runId: string,
): string {
  const name = typeof subject === 'string' ? subject : `${recordsPrefix}${subject.record}`;
  const quoted = name.replaceAll(/^/gmu, '> ');
  return `# ${title}\n\n- Run: ${runId}\n\n## Subject\n\n${quoted}\n\n## Points\n\n${report}\n\n${formatRecordPoints(points)}\n`;
}

export function fileStressRecord(
  puni: PuniStressSdk,
  values: PuniRecordTaskValues,
  body: string,
  env: PuniServiceCallEnv,
) {
  const state = puni.checkoutRegistry.locate(env.workspace.root);
  const records = puni.checkoutRegistry.resolve(state, 'system-records');
  const code = puni.checkoutRegistry.resolve(state, 'system-state');
  return puni.remoteRecords.read(records.root, (files) => {
    try {
      const path = puni.recordsCatalog.file(files, {
        ...values,
        kind: 'research',
        author: authorOf(env),
        rules: state.registry.rulesVersion,
        commit:
          env.run?.startCommit ?? puni.checkoutFiles.open(code.root, code.type).readHeadCommit(),
        body,
      });
      return { output: { path, text: files.readText(path) } };
    } catch (cause) {
      if (isRecordRefusal(cause))
        refuseCall(
          cause.message,
          cause,
          isRecordValuesRefusal(cause) ? 'record-values' : undefined,
        );
      throw cause;
    }
  });
}

interface ReportState extends PuniWorkflowPointState {
  readonly report?: string | undefined;
}

function reportDraft({ report }: Pick<ReportState, 'report'>): {
  readonly text: string;
  readonly digest: string;
} {
  const text = requireKept(report, 'research report draft');
  return { text, digest: digestOfDraft({ report: text }) };
}

export function stressVerificationTasks<State extends ReportState>(
  criteria: (state: State) => readonly PuniWorkflowPointCriterion[],
) {
  const verify = createAgentTask<State, PuniWorkflowPointUpdate, typeof verifyReplySchema>(
    'verify',
    {
      ...performPoints.verify,
      input: (state) => {
        const { text, digest } = reportDraft(state);
        return verifyInput(
          {
            draft: text,
            instruction:
              'Verify that the research report accurately records the resolutions. Its source is kept as it was.',
          },
          criteria(state),
          state.points,
          digest,
        );
      },
      reply: {
        schema: verifyReplySchema,
        judge: (reply, state, { workspace }) => {
          const path = hostPathIn(reply, workspace.root);
          if (path !== undefined) {
            return Promise.resolve({
              kind: 'refused',
              reason: `the reply names ${path}. Name a file by its path in its repository.`,
              code: 'host-path',
            });
          }
          const { digest } = reportDraft(state);
          const checked = takeChecks(reply, state.points, digest, criteria(state));
          return Promise.resolve(
            'code' in checked
              ? { kind: 'refused', code: checked.code, reason: checked.reason }
              : { kind: 'accepted', update: checked.update },
          );
        },
      },
      then: 'verified',
    },
  );
  const verified = createTask<State, PuniWorkflowPointUpdate>('verified', {
    run: (state) => {
      const { digest } = reportDraft(state);
      const missing = changesToMake(state.points, digest).map(
        ({ id, verification }) =>
          `${id}: ${verification?.draft === digest ? verification.evidence : 'no verification is bound to the report'}`,
      );
      const noticed = state.points
        .filter(({ impact }) => impact === undefined)
        .map(({ id, title }) => `${id}: ${title} has no score`);
      const problems = [...missing, ...noticed];
      if (problems.length > 0) {
        blockTask(`the research report could not be verified: ${problems.join(', ')}`);
      }
      return Promise.resolve({});
    },
  });
  return { verify, verified };
}
