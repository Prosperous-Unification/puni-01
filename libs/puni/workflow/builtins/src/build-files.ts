import { join, resolve, basename } from 'node:path';
import type {
  PuniLeafOrigin,
  PuniBoundWorktree,
  PuniLeafJournalEntry,
} from '@puni-monorepo/shared-plan';
import { describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import { buildStrictnessSchema, planningModule } from '@puni-monorepo/shared-planning';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { getConfig } from '@langchain/langgraph';
import { DiBag } from 'di-bag';
import { buildOverrides, type PuniBuildHost } from './build';
import type { PuniBuildHostRequirements } from './build-host';
import { findVisits } from './point-tasks';
import { type } from 'arktype';
import { PuniPlanUnbuildable } from './failures';

/** The files a build keeps outside the checkout, as the build host reads and writes them. */
export interface PuniBuildFiles {
  readText(path: string): string | undefined;
  writeText(path: string, text: string): void;
}

/** `fallback` when the file is absent; throws naming the file when it does not meet `schema`. */
export function readJson<Schema extends type.Any>(
  text: string | undefined,
  path: string,
  schema: Schema,
  fallback: Schema['infer'],
): Schema['infer'] {
  if (text === undefined) return fallback;
  const read: unknown = schema(JSON.parse(text));
  if (read instanceof type.errors)
    throw new PuniPlanUnbuildable({
      details: { reason: `${path} is not what a build keeps: ${read.summary}` },
    });
  return read;
}

const journalOwner = type({
  runId: 'string',
  store: 'string',
  file: 'string',
  startedAt: 'string',
});
type PuniJournalOwner = typeof journalOwner.infer;

const privateReceipt = type({
  id: 'string',
  run: 'string',
  attempt: 'number.integer > 0',
  worktree: 'string',
  base: 'string',
});

function verifyAttemptReceipt(
  files: PuniBuildFiles,
  digest: string,
  origin: PuniLeafOrigin,
  worktree: PuniBoundWorktree,
) {
  const { directory, base, receipt } = worktree;
  const dotGit = join(directory, '.git');
  const gitDirectory = files
    .readText(dotGit)
    ?.trim()
    .match(/^gitdir: (.+)$/u)?.[1];
  const privateDirectory = gitDirectory && resolve(directory, gitDirectory);
  const stored =
    privateDirectory &&
    readJson(
      files.readText(join(privateDirectory, 'puni-leaf-attempt.json')),
      directory,
      privateReceipt.or('undefined'),
      undefined,
    );
  if (
    !stored ||
    basename(directory) !==
      `build-${digest.slice(0, 12)}-${origin.leaf}-${String(origin.attempt)}` ||
    files.readText(join(privateDirectory || directory, 'gitdir'))?.trim() !== dotGit ||
    stored.id !== receipt ||
    stored.run !== origin.runId ||
    stored.attempt !== origin.attempt ||
    stored.worktree !== directory ||
    stored.base !== base
  )
    throw new PuniPlanUnbuildable({
      details: { reason: `leaf ${origin.leaf} has no matching private attempt receipt` },
    });
}

const claimFile = type({
  digest: 'string',
  'owner?': journalOwner,
  'journal?': 'string',
  'transfer?': { predecessor: journalOwner, endedAt: 'string' },
  'settings?': {
    source: 'string',
    commit: 'string | null',
    digest: 'string',
    overrides: { '[string]': 'unknown' },
    defaults: buildStrictnessSchema,
    strictnessSettings: buildStrictnessSchema,
    provenance: {
      '[string]':
        "'default' | 'preset' | 'override' | 'compatibility' | 'owner policy' | 'risk floor'",
    },
  },
});

const predecessorRecord = type({
  runId: 'string',
  startedAt: 'string',
  workflow: 'string',
  workspace: 'string',
  journal: 'string | undefined',
  digest: 'unknown',
  endedAt: 'string | undefined',
});
interface BuildFence {
  readonly runId: string;
  readonly store: string;
  readonly startedAt: string;
  canonicalPath(path: string): string;
  storeFile(path: string): string;
  withJournalClaim<Value>(directory: string, apply: (journal: string) => Value): Value;
  legacyBuildStores(records: string): readonly string[];
  buildRecordAt(path: string): unknown;
  dispatch(apply: () => void): Promise<void>;
}
function isBuildFence(value: unknown): value is BuildFence {
  return (
    typeof value === 'object' &&
    value !== null &&
    'runId' in value &&
    typeof value.runId === 'string' &&
    'store' in value &&
    typeof value.store === 'string' &&
    'startedAt' in value &&
    typeof value.startedAt === 'string' &&
    'canonicalPath' in value &&
    typeof value.canonicalPath === 'function' &&
    'storeFile' in value &&
    typeof value.storeFile === 'function' &&
    'withJournalClaim' in value &&
    typeof value.withJournalClaim === 'function' &&
    'legacyBuildStores' in value &&
    typeof value.legacyBuildStores === 'function' &&
    'buildRecordAt' in value &&
    typeof value.buildRecordAt === 'function' &&
    'dispatch' in value &&
    typeof value.dispatch === 'function'
  );
}
function buildFence(): BuildFence {
  const fence: unknown = getConfig().configurable?.['puniExecution'];
  if (!isBuildFence(fence))
    throw new PuniPlanUnbuildable({
      details: { reason: 'missing engine-verified build store and lease' },
    });
  return fence;
}

/** Acquires or transfers a build journal under the executor's current fence. */
export function createJournalClaim({
  git,
  recordsGit,
  recordsRoot,
  readLeaves,
}: {
  readonly git: PuniBuildFiles;
  readonly recordsGit: PuniBuildHostRequirements['recordsGit'];
  readonly recordsRoot: (env: PuniServiceCallEnv) => string;
  readonly readLeaves: (path: string) => Readonly<Record<string, PuniLeafJournalEntry>>;
}): PuniBuildHost['claim'] {
  return async (digest, journal, env, inputs, transfer) => {
    const directory = resolve(env.workspace.root, journal);
    let close: (() => Promise<void>) | undefined;
    const freshSettings = () => {
      if (inputs === undefined) return undefined;
      const root = recordsRoot(env);
      const head = recordsGit.readFullHead(root);
      if ('failure' in head) throw new PuniPlanUnbuildable({ details: { reason: head.failure } });
      const container = DiBag.createBuilder()
        .withInstalledModules([planningModule])
        .withServices({ git: () => recordsGit })
        .buildContainer();
      close = () => container.close();
      {
        const level = buildStrictnessSchema.get('strictness').or('undefined')(inputs['strictness']);
        if (level instanceof type.errors)
          throw new PuniPlanUnbuildable({ details: { reason: 'strictness ' + level.summary } });
        const settings = container.resolve('planningSettings').resolveBuild({
          root,
          commit: head.text,
          settings: inputs['settings-preset'],
          set: buildOverrides(inputs),
          strictness: level,
        });
        if (settings.strictnessSettings.finalReview.maxDiscoveryRounds > findVisits)
          throw new PuniPlanUnbuildable({
            details: { reason: `finalReview.maxDiscoveryRounds exceeds ${String(findVisits)}` },
          });
        return settings;
      }
    };
    const acquire = (canonical: string, owner?: PuniJournalOwner) => {
      const path = join(canonical, 'claim.json');
      const held = readJson(git.readText(path), path, claimFile.or('undefined'), undefined);
      if (held !== undefined && held.digest !== digest)
        return `the journal ${canonical} holds the build of another plan, ${held.digest}`;
      if (held?.journal !== undefined && held.journal !== canonical)
        return `the claim belongs to journal ${held.journal}`;
      if (
        held?.owner !== undefined &&
        owner !== undefined &&
        held.owner.runId === owner.runId &&
        held.owner.store === owner.store &&
        held.owner.file === owner.file &&
        held.owner.startedAt === owner.startedAt
      )
        return held.settings;
      if (held === undefined) {
        if (transfer !== undefined) return 'the predecessor claim is missing';
        const settings = freshSettings();
        git.writeText(
          path,
          JSON.stringify(
            scrubbedFields({ digest, settings, ...(owner && { owner, journal: canonical }) }),
          ),
        );
        return settings;
      }
      if (owner === undefined && held.owner === undefined && transfer === undefined)
        return held.settings;
      if (transfer === undefined || owner === undefined)
        return `the journal requires an authorized transfer from ${held.owner?.runId ?? 'its legacy owner'}`;
      const predecessor = transfer.expectedOwner;
      if (
        predecessor === owner.runId ||
        (held.owner !== undefined && held.owner.runId !== predecessor)
      )
        return 'the journal belongs to another executor';
      const starts = Object.entries(readLeaves(join(canonical, 'leaves.json'))).filter(
        (pair): pair is [string, Extract<(typeof pair)[1], { state: 'started' }>] =>
          pair[1].state === 'started',
      );
      if (held.owner === undefined && starts.length === 0)
        return 'no retained attempt identifies the legacy owner';
      for (const [leaf, entry] of starts) {
        const attempt = entry.attempt ?? entry.failures + 1;
        const origin = entry.origin ?? (entry.runId && { runId: entry.runId, leaf, attempt });
        if (
          !origin ||
          origin.leaf !== leaf ||
          origin.attempt !== attempt ||
          entry.runId !== predecessor ||
          (origin.runId !== predecessor && origin.runId !== held.transfer?.predecessor.runId)
        )
          return `leaf ${leaf} has conflicting attempt attribution`;
        if (entry.worktree === undefined) return `leaf ${leaf} has no bound worktree receipt`;
        verifyAttemptReceipt(git, digest, origin, entry.worktree);
      }
      const stores = held.owner
        ? [held.owner.store]
        : buildFence().legacyBuildStores(recordsRoot(env));
      const evidence = [];
      for (const store of stores) {
        if (store === owner.store) continue;
        let snapshot: unknown;
        try {
          snapshot = buildFence().buildRecordAt(store);
        } catch (cause) {
          throw new PuniPlanUnbuildable({
            details: { reason: `cannot read predecessor store ${store}: ${describeCause(cause)}` },
            cause,
          });
        }
        const record = predecessorRecord(snapshot);
        if (record instanceof type.errors)
          return `invalid predecessor record at ${store}: ${record.summary}`;
        if (record.runId !== predecessor) continue;
        if (
          buildFence().canonicalPath(store) !== store ||
          (held.owner !== undefined &&
            (held.owner.file !== buildFence().storeFile(store) ||
              held.owner.startedAt !== record.startedAt))
        )
          return `the predecessor store ${store} was substituted`;
        if (
          record.workflow !== 'build' ||
          !record.journal ||
          buildFence().canonicalPath(resolve(record.workspace, record.journal)) !== canonical ||
          record.digest !== digest
        )
          return 'the predecessor record has conflicting build inputs, journal or pinned plan';
        if (!record.endedAt) return 'the predecessor run has no terminal end';
        evidence.push({
          predecessor: {
            runId: predecessor,
            store,
            file: buildFence().storeFile(store),
            startedAt: record.startedAt,
          },
          endedAt: record.endedAt,
        });
      }
      if (evidence.length !== 1) return 'the predecessor store is missing or ambiguous';
      git.writeText(
        path,
        JSON.stringify(
          scrubbedFields({ ...held, owner, journal: canonical, transfer: evidence[0] }),
        ),
      );
      return held.settings;
    };
    try {
      if (env.run === undefined && transfer === undefined) return acquire(directory);
      const fence = buildFence();
      if (fence.runId !== env.run?.runId || fence.store !== env.run.state)
        return 'the journal claim requires the engine-verified run and store';
      const owner = {
        runId: fence.runId,
        store: fence.canonicalPath(fence.store),
        file: fence.storeFile(fence.store),
        startedAt: fence.startedAt,
      };
      let answer: Awaited<ReturnType<PuniBuildHost['claim']>>;
      await fence.dispatch(() => {
        answer = fence.withJournalClaim(directory, (canonical) => acquire(canonical, owner));
      });
      return answer;
    } catch (cause) {
      throw new PuniPlanUnbuildable({
        details: { reason: `cannot claim journal ${journal}: ${describeCause(cause)}` },
        cause,
      });
    } finally {
      await close?.();
    }
  };
}
