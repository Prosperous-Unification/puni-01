import { getConfig } from '@langchain/langgraph';
import { PuniBuildStepFailed } from './failures';
import { failureTextFields, scrubbedFields } from '@puni-monorepo/shared-failures';
import type {
  PuniBindWorktree,
  PuniLeafBuildPorts,
  PuniLeafJournal,
} from '@puni-monorepo/shared-plan';
import { type } from 'arktype';
import { type PuniBuildFiles, readJson } from './build-files';

const leafEntries = type({
  '[string]': type({
    state: "'started'",
    failures: 'number',
    'attempt?': 'number.integer > 0',
    'earlier?': 'string',
    'holder?': 'string',
    'runId?': 'string',
    'checkpoint?': 'string',
    'origin?': { runId: 'string', leaf: 'string', attempt: 'number.integer > 0' },
    'worktree?': { directory: 'string', base: 'string', receipt: 'string' },
    'proof?': 'string',
  })
    .or({ state: "'failed'", failures: 'number', reason: 'string', 'stops?': 'string[]' })
    .or({ state: "'done' | 'pending'", failures: 'number', delivery: 'string' })
    .and({
      'interruptions?': type({
        runId: 'string',
        holder: 'string',
        checkpoint: 'string',
        attempt: 'number.integer > 0',
        reason: 'string',
        'proof?': 'string',
      }).array(),
    }),
});

export function leafEntriesAt(files: PuniBuildFiles, path: string) {
  return readJson(files.readText(path), path, leafEntries, {});
}

/** A started leaf records the attempt's origin alongside its worktree receipt, holder and accepted proof.
 * Older entries derive the attempt from failures + 1. A successor keeps the previous failure and
 * partial work while reconciling delivery. Each write replaces one leaf and preserves its siblings. */
export function createLeafJournal(
  files: PuniBuildFiles,
  path: string,
  execution?: Execution,
): PuniLeafJournal & {
  readonly bindWorktree: PuniBindWorktree;
} {
  const entries = () => leafEntriesAt(files, path);
  const journal: PuniLeafJournal = {
    execution,
    read: () => Promise.resolve(new Map(Object.entries(entries()))),
    write: async (number, entry) => {
      const write = () => {
        files.writeText(
          path,
          JSON.stringify(
            scrubbedFields({ ...entries(), [number]: entry }, [...failureTextFields, 'earlier']),
          ),
        );
      };
      if (execution === undefined) write();
      else await execution.dispatch(write);
    },
  };
  return {
    ...journal,
    async bindWorktree(number, attempt, worktree) {
      const entry = entries()[number];
      if (
        entry?.state !== 'started' ||
        entry.attempt !== attempt ||
        (entry.worktree !== undefined &&
          (entry.worktree.receipt !== worktree.receipt ||
            entry.worktree.directory !== worktree.directory ||
            entry.worktree.base !== worktree.base))
      )
        throw new PuniBuildStepFailed({
          details: {
            reason: `the retained attempt of leaf ${number} does not match its worktree receipt`,
          },
        });
      if (entry.worktree === undefined) await journal.write(number, { ...entry, worktree });
    },
  };
}

type Execution = NonNullable<PuniLeafJournal['execution']>;
function isFence(value: unknown): value is Pick<Execution, 'holder' | 'dispatch'> {
  return (
    value !== null &&
    typeof value === 'object' &&
    'holder' in value &&
    typeof value.holder === 'string' &&
    'dispatch' in value &&
    typeof value.dispatch === 'function'
  );
}

export function leafExecution(runId: string | undefined): Execution {
  const config = getConfig();
  const fence: unknown = config.configurable?.['puniExecution'];
  if (runId === undefined || !isFence(fence))
    throw new PuniBuildStepFailed({
      details: { reason: 'the leaf build requires a current run lease' },
    });
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  if (
    info === null ||
    typeof info !== 'object' ||
    !('checkpointId' in info) ||
    typeof info.checkpointId !== 'string'
  )
    throw new PuniBuildStepFailed({
      details: { reason: 'the leaf build requires its graph checkpoint' },
    });
  return { ...fence, runId, signal: config.signal, checkpoint: info.checkpointId };
}

const takenLeaves = type({
  '[string]': {
    number: 'string',
    'commits?': 'string[]',
    'cited?': 'string',
    tests: 'string[]',
    docs: 'string[]',
    scores: 'number[]',
    docsNone: 'string[]',
    points: 'string[]',
  },
});

export function takenLeavesAt(
  files: PuniBuildFiles,
  path: string,
  execution: Execution,
): PuniLeafBuildPorts['taken'] {
  const entries = () => readJson(files.readText(path), path, takenLeaves, {});
  return {
    read: () => Promise.resolve(new Map(Object.entries(entries()))),
    async write(leaf) {
      await execution.dispatch(() => {
        files.writeText(
          path,
          JSON.stringify(scrubbedFields({ ...entries(), [leaf.number]: leaf })),
        );
      });
    },
  };
}
