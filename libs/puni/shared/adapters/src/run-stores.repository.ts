import { createHash, randomUUID } from 'node:crypto';
import { isRecord } from './agent-processes.repository';
import { type } from 'arktype';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { Pool } from 'pg';
import { describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import type {
  PuniRemoteTips,
  PuniRunStoreLocation,
  PuniRunStores,
} from '@puni-monorepo/shared-ports';
import { PuniBunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';
import { PuniWorktreeBroken, PuniRunStoreUnopened, PuniRunStoreLocationInvalid } from './failures';
import { PuniBunSqliteRoundJournal, PuniPostgresRoundJournal } from './round-journal.repository';
import { PuniBunSqliteRunRecords, PuniPostgresRunRecords } from './run-records.repository';

function nameOf(location: PuniRunStoreLocation): string {
  if (location.kind === 'sqlite') return location.path;
  if (!URL.canParse(location.url)) return 'a PostgreSQL URL that is not a URL';
  const url = new URL(location.url);
  url.password = '';
  url.username = '';
  return url.toString();
}

export function createRunStores(): PuniRunStores {
  return {
    async open(location) {
      try {
        if (location.kind === 'sqlite') {
          if (!location.path.startsWith('/'))
            throw new PuniRunStoreLocationInvalid({
              details: { reason: 'the path is not absolute' },
            });
          const checkpointer = new PuniBunSqliteCheckpointer(location.path);
          const records = new PuniBunSqliteRunRecords(location.path);
          const journal = new PuniBunSqliteRoundJournal(location.path);
          return {
            checkpointer,
            checkpointerFor: (holder) => checkpointer.fencedBy(holder),
            records,
            journal,
            close: () => {
              checkpointer.close();
              records.close();
              journal.close();
              return Promise.resolve();
            },
          };
        }
        if (!/^postgres(?:ql)?:\/\//u.test(location.url)) {
          throw new PuniRunStoreLocationInvalid({
            details: { reason: 'the URL is not postgres:// or postgresql://' },
          });
        }
        const pool = new Pool({ connectionString: location.url });
        const checkpointer = new PostgresSaver(pool);
        await checkpointer.setup();
        return {
          checkpointer,
          checkpointerFor: () => checkpointer,
          records: new PuniPostgresRunRecords(pool),
          journal: new PuniPostgresRoundJournal(pool),
          close: () => pool.end(),
        };
      } catch (cause) {
        throw new PuniRunStoreUnopened({
          details: { store: nameOf(location), reason: describeCause(cause) },
          cause,
        });
      }
    },
  };
}

const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const attemptReceipt = type({
  id: 'string',
  run: 'string',
  worktree: 'string',
  base: commitId,
  attempt: 'number',
  'holder?': 'string',
  tips: { '[string]': { url: 'string', 'tips?': { '[string]': 'string' } } },
  'candidate?': {
    commit: commitId,
    pushes: 'string[]',
    points: type({
      question: 'string',
      decision: 'string',
      againstDesign: 'boolean',
      touches: 'string[]',
    }).array(),
  },
});
const pushReceipt = type({
  candidate: commitId,
  base: commitId,
  head: commitId,
  previous: 'string',
  'pull?': 'string',
});

function receiptOf<Schema extends type.Any>(
  path: string,
  schema: Schema,
): Schema['infer'] | undefined {
  if (!existsSync(path)) return undefined;
  const receipt: unknown = schema(JSON.parse(readFileSync(path, 'utf8')));
  if (receipt instanceof type.errors)
    throw new PuniWorktreeBroken({
      details: { reason: `invalid receipt in ${path}: ${receipt.summary}` },
    });
  return receipt;
}

function saveReceipt(path: string, receipt: unknown): void {
  const temporary = `${path}.${randomUUID()}`;
  writeFileSync(temporary, JSON.stringify(scrubbedFields(receipt, ['points', 'pull'])), {
    mode: 0o600,
  });
  renameSync(temporary, path);
}

const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

export function worktreeReceipts({
  gitDirectory,
  directory,
  run,
  base,
  attempt,
  holder,
  observed,
}: {
  readonly gitDirectory: string;
  readonly directory: string;
  readonly run: string;
  readonly base: string;
  readonly attempt: number;
  readonly holder: string | undefined;
  readonly observed: PuniRemoteTips;
}) {
  const receiptPath = join(gitDirectory, 'puni-leaf-attempt.json');
  const previous = receiptOf(receiptPath, attemptReceipt);
  if (
    previous !== undefined &&
    (previous.run !== run ||
      previous.worktree !== directory ||
      previous.base !== base ||
      previous.attempt !== attempt)
  )
    throw new PuniWorktreeBroken({
      details: { reason: `attempt receipt does not match ${directory}` },
    });

  const receipt = previous ?? {
    id: randomUUID(),
    run,
    attempt,
    worktree: directory,
    base,
    ...(holder === undefined ? {} : { holder }),
    tips: Object.fromEntries(
      Object.entries(observed).map(([name, value]) => [
        name,
        { ...value, url: digestOf(value.url) },
      ]),
    ),
  };
  const tips = Object.fromEntries(
    Object.entries(receipt.tips).map(([name, value]) => {
      const url = observed[name]?.url;
      return [
        name,
        { ...value, url: url !== undefined && digestOf(url) === value.url ? url : value.url },
      ];
    }),
  );
  return {
    id: receipt.id,
    candidate: previous?.candidate,
    tips,
    begin: () => {
      if (previous === undefined) saveReceipt(receiptPath, receipt);
    },
    save: (candidate: NonNullable<typeof attemptReceipt.infer.candidate>) => {
      saveReceipt(receiptPath, { ...receipt, candidate });
    },
  };
}

export interface PuniOriginalPullRequest {
  readonly pull: string;
  readonly head: string;
  readonly receipt?: {
    readonly branch: string;
    readonly commit: string;
    readonly destination: string;
  };
}

export const missingPullRequest = type({
  errors: type({ type: "'NOT_FOUND'" }).array().atLeastLength(1),
});
const mergedPull = type({
  url: 'string',
  state: "'MERGED'",
  repository: { nameWithOwner: 'string' },
  headRepository: { nameWithOwner: 'string' },
  headRefName: 'string',
  headRefOid: 'string',
  baseRefName: 'string',
  mergeCommit: { oid: commitId },
});
// GitHub can count unrelated events even when timeline nodes are filtered.
const historyPage = type({
  nodes: 'unknown[]',
  pageInfo: { hasPreviousPage: 'boolean', hasNextPage: 'boolean', endCursor: 'string | null' },
});
const mergeQuery = `query($owner:String!, $name:String!, $number:Int!, $after:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      url state repository { nameWithOwner } headRepository { nameWithOwner }
      headRefName headRefOid baseRefName mergeCommit { oid }
      timelineItems(first:100, after:$after, itemTypes:[BASE_REF_CHANGED_EVENT]) {
        nodes { __typename } pageInfo { hasPreviousPage hasNextPage endCursor }
      }
    }
  }
}`;

export async function originalMergeTarget(
  { pull, head, receipt }: PuniOriginalPullRequest,
  page: (args: readonly string[]) => Promise<unknown>,
) {
  const [, owner, name, number] =
    /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/pull\/([1-9]\d*)$/u.exec(pull) ?? [];
  if (
    owner === undefined ||
    name === undefined ||
    number === undefined ||
    name === '.' ||
    name === '..'
  )
    return undefined;
  const repository = `${owner}/${name}`;
  if (receipt !== undefined) {
    const destination =
      /^(?:https:\/\/github\.com\/|(?:ssh:\/\/git@github\.com\/|git@github\.com:))([\w.-]+\/[\w.-]+?)(?:\.git)?$/iu.exec(
        receipt.destination,
      )?.[1];
    if (destination?.toLowerCase() !== repository.toLowerCase()) return undefined;
  }
  const cursors = new Set<string>();
  let after: string | undefined;
  let originalBase: string | undefined;
  let merge: string | undefined;
  for (;;) {
    const response = await page([
      'api',
      'graphql',
      '--hostname',
      'github.com',
      '-f',
      `query=${mergeQuery}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `number=${number}`,
      ...(after === undefined ? [] : ['-f', `after=${after}`]),
    ]);
    if (!isRecord(response) || 'errors' in response || !isRecord(response['data']))
      return undefined;
    const repo = response['data']['repository'];
    const raw = isRecord(repo) ? repo['pullRequest'] : undefined;
    const pr = mergedPull(raw);
    if (
      pr instanceof type.errors ||
      pr.url !== pull ||
      pr.repository.nameWithOwner !== repository ||
      pr.headRepository.nameWithOwner !== repository ||
      pr.headRefName !== head ||
      (receipt !== undefined &&
        (pr.baseRefName !== receipt.branch || pr.headRefOid !== receipt.commit)) ||
      (originalBase !== undefined &&
        (originalBase !== pr.baseRefName || merge !== pr.mergeCommit.oid))
    )
      return undefined;
    originalBase = pr.baseRefName;
    merge = pr.mergeCommit.oid;
    if (receipt !== undefined) break;
    const history = historyPage(isRecord(raw) ? raw['timelineItems'] : undefined);
    if (
      history instanceof type.errors ||
      history.nodes.length !== 0 ||
      (after === undefined && history.pageInfo.hasPreviousPage)
    )
      return undefined;
    if (!history.pageInfo.hasNextPage) break;
    const cursor = history.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) return undefined;
    cursors.add(cursor);
    after = cursor;
  }
  return { repository, originalBase, merge };
}

export function pushReceipts(
  directory: string,
  target: {
    readonly run: string;
    readonly target: string;
    readonly branch: string;
    readonly head: string;
    readonly mayMerge: boolean;
  },
) {
  const path = join(directory, `puni-push-${digestOf(JSON.stringify(target))}.json`);
  let receipt = receiptOf(path, pushReceipt);
  return {
    originalPullRequest(reason: string) {
      const pinned =
        /^(?:CI failed on |the forge refused to merge )(\S+?):(?=\s|$)/u.exec(reason)?.[1] ??
        /^the checks of (\S+) had not passed after [0-9]+(?:\.[0-9]+)? s(?=\s|$)/u.exec(
          reason,
        )?.[1];
      if (
        receipt !== undefined &&
        (receipt.pull === undefined || (pinned !== undefined && pinned !== receipt.pull))
      )
        return undefined;
      const pull = receipt?.pull ?? pinned;
      if (pull === undefined) return undefined;
      return {
        pull,
        head: target.head,
        ...(receipt === undefined
          ? {}
          : {
              receipt: { branch: target.branch, commit: receipt.head, destination: target.target },
            }),
      };
    },
    get pull() {
      return receipt?.pull;
    },
    isPushedHead(head: string) {
      return receipt?.head === head;
    },
    hasUnexpectedHead(head: string) {
      return receipt !== undefined && head !== receipt.head && head !== receipt.previous;
    },
    validate(prepared: typeof pushReceipt.infer, parents: string | undefined) {
      const matches = target.mayMerge
        ? parents === `${prepared.base} ${prepared.candidate}`
        : prepared.head === prepared.candidate;
      if (!matches)
        throw new PuniWorktreeBroken({
          details: {
            reason: `the push receipt for ${target.head} does not match its candidate and base`,
          },
        });
    },
    matching(candidate: string, base: string) {
      return receipt?.candidate === candidate && (!target.mayMerge || receipt.base === base)
        ? receipt
        : undefined;
    },
    save(prepared: typeof pushReceipt.infer) {
      receipt = { ...(receipt?.pull === undefined ? {} : { pull: receipt.pull }), ...prepared };
      saveReceipt(path, receipt);
    },
  };
}

export type PuniBindWorktree = (
  number: string,
  attempt: number,
  worktree: { readonly directory: string; readonly base: string; readonly receipt: string },
) => Promise<void>;

export interface PuniLeafExecution {
  readonly runId: string;
  readonly holder: string;
  readonly signal?: AbortSignal | undefined;
  dispatch(apply?: () => void): Promise<void>;
}

/** The storage lock covers starting an action. Its asynchronous work then runs outside the lock. */
export function leafDispatch(execution?: PuniLeafExecution) {
  const dispatch = async (apply?: () => void) => {
    execution?.signal?.throwIfAborted();
    if (execution === undefined) apply?.();
    else await execution.dispatch(apply);
  };
  const start = async <Value>(apply: () => Promise<Value>): Promise<Value> => {
    let started: Promise<Value> | undefined;
    await dispatch(() => {
      started = apply();
    });
    if (started === undefined)
      throw new PuniWorktreeBroken({
        details: { reason: 'the execution fence did not dispatch the leaf action' },
      });
    return started;
  };
  return { dispatch, start };
}
