import { dirname, join } from 'node:path';
import { isRecord, parseJson, repositoryTypes } from '@puni-monorepo/shared-checkout';
import { describeCause, errnoOf, scrubbedFields } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type {
  PuniFiledReview,
  PuniReviewFilingClaim,
  PuniReviewJournalResource,
  PuniReviewRecordDraft,
  PuniReviewStartIntent,
} from './contract';
import { refuseClaimOfUnfiledKind, refuseReview, PuniReviewInputFailed } from './failures';
import { readReviewInput } from './review-input';

const version = 1;

function eventPath(path: string, index: number): string {
  return `${path}.${String(index + 1)}.json`;
}

// Beside the journal, so a state path's start and filing steps never interleave and two journals never wait on each other.
const lockPath = (path: string): string => `${path}.lock`;
const intentPath = (path: string): string => `${path}.start.json`;
const claimPath = (path: string): string => `${path}.claim.json`;
const filedPath = (path: string): string => `${path}.filed.json`;

function readIntent(value: unknown): PuniReviewStartIntent | undefined {
  if (!isRecord(value)) return undefined;
  const { runId, root, ref, snapshotCommit } = value;
  if (typeof runId !== 'string' || typeof root !== 'string') return undefined;
  if (typeof ref !== 'string' || typeof snapshotCommit !== 'string') return undefined;
  return { runId, root, ref, snapshotCommit };
}

/** A draft as written, its kind any string, so a claim another CLI made reads as well formed. */
type PuniWrittenDraft = Omit<PuniReviewRecordDraft, 'kind'> & { readonly kind: string };

/** A claim as written, holding a draft of any kind. */
type PuniWrittenClaim = Omit<PuniReviewFilingClaim, 'draft'> & { readonly draft: PuniWrittenDraft };

const isFiledKind = (kind: string): kind is PuniReviewRecordDraft['kind'] =>
  kind === 'finding' || kind === 'assessment-review';

function readDraft(value: unknown): PuniWrittenDraft | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, title, topics, summary, commit, rules, author, body, date, createdAt } = value;
  if (typeof kind !== 'string') return undefined;
  if (typeof rules !== 'number' || !Number.isSafeInteger(rules)) return undefined;
  if (typeof title !== 'string' || typeof topics !== 'string') return undefined;
  if (typeof summary !== 'string' || typeof commit !== 'string') return undefined;
  if (typeof author !== 'string' || typeof body !== 'string') return undefined;
  if (typeof date !== 'string' || typeof createdAt !== 'string') return undefined;
  return { kind, title, topics, summary, commit, rules, author, body, date, createdAt };
}

function readClaim(value: unknown): PuniWrittenClaim | undefined {
  if (!isRecord(value) || !isRecord(value['records'])) return undefined;
  const { filing, findings } = value;
  const draft = readDraft(value['draft']);
  const { root, type: named } = value['records'];
  const type = repositoryTypes.find((each) => each === named);
  if (typeof filing !== 'string' || draft === undefined || !Array.isArray(findings)) {
    return undefined;
  }
  if (typeof root !== 'string' || type === undefined) return undefined;
  return { filing, draft, records: { root, type }, findings };
}

function readFiled(value: unknown): PuniFiledReview | undefined {
  if (!isRecord(value) || typeof value['path'] !== 'string') return undefined;
  const { findings } = value;
  if (!Array.isArray(findings)) return undefined;
  const { text } = value;
  if (text !== undefined && typeof text !== 'string') return undefined;
  return { path: value['path'], findings, ...(text === undefined ? {} : { text }) };
}

export function createReviewJournal({
  fileSystem,
}: {
  readonly fileSystem: PuniFileSystem;
}): PuniReviewJournalResource {
  function readPath<Value>(path: string, read: () => Value): Value {
    try {
      return read();
    } catch (cause) {
      throw new PuniReviewInputFailed({
        details: { reason: `cannot read ${path}: ${describeCause(cause)}` },
        cause,
      });
    }
  }

  function shape(path: string) {
    return readPath(path, () => fileSystem.stat(path, 'no-follow'));
  }

  function readInput(path: string): unknown {
    if (shape(path) !== 'file') {
      refuseReview(`${path} must be an existing regular file`);
    }
    const parsed = parseJson(readPath(path, () => fileSystem.readText(path)));
    if ('problem' in parsed) refuseReview(`${path} ${parsed.problem}`);
    return parsed.value;
  }

  function create(path: string, value: unknown): void {
    if (shape(path) !== 'absent') refuseReview(`${path} already exists`);
    const text = `${JSON.stringify(scrubbedFields(value))}\n`;
    try {
      fileSystem.writeNew(path, text);
    } catch (cause) {
      if (errnoOf(cause) === 'EEXIST') {
        refuseReview(`${path} already exists; read the current task before retrying`);
      }
      throw new PuniReviewInputFailed({
        details: { reason: `cannot write ${path}: ${describeCause(cause)}` },
        cause,
      });
    }
  }

  function remove(path: string): void {
    try {
      fileSystem.remove(path);
    } catch (cause) {
      throw new PuniReviewInputFailed({
        details: { reason: `cannot remove ${path}: ${describeCause(cause)}` },
        cause,
      });
    }
  }

  // What `path` holds, read by `read`, or undefined where it is absent; a file `read` refuses fails naming it.
  function held<Value>(path: string, read: (value: unknown) => Value | undefined) {
    if (shape(path) === 'absent') return undefined;
    const value = read(readInput(path));
    if (value === undefined) {
      throw new PuniReviewInputFailed({
        details: { reason: `${path} is not one puni wrote; move it aside and repeat` },
      });
    }
    return value;
  }

  // The CLI commit a run saves in `cli-commit` beside its state, which holds the journal at `path`.
  function savedCliCommit(path: string) {
    const saved = join(dirname(path), 'cli-commit');
    if (shape(saved) !== 'file') return { path: saved, commit: undefined };
    const commit = readPath(saved, () => fileSystem.readText(saved)).trim();
    return { path: saved, commit: commit === '' ? undefined : commit };
  }

  return {
    readInput,
    create(path, input) {
      for (const taken of [eventPath(path, 0), claimPath(path), filedPath(path)]) {
        if (shape(taken) !== 'absent') {
          refuseReview(`${taken} already exists for ${path}; use a new state path`);
        }
      }
      create(path, { version, input });
    },
    read(path) {
      const value = readInput(path);
      if (!isRecord(value) || value['version'] !== version)
        refuseReview(`${path} has an unsupported review state version`);
      const input = readReviewInput(value['input']);
      const results: unknown[] = [];
      for (let index = 0; ; index++) {
        const event = eventPath(path, index);
        if (shape(event) === 'absent') return { input, results };
        results.push(readInput(event));
      }
    },
    append(path, index, response) {
      create(eventPath(path, index), response);
    },
    runLocked: (path, work) => fileSystem.withLock(lockPath(path), work),
    isJournal: (path) => shape(path) !== 'absent',
    startIntent: (path) => held(intentPath(path), readIntent),
    writeStartIntent(path, intent) {
      create(intentPath(path), intent);
    },
    removeStartIntent(path) {
      remove(intentPath(path));
    },
    filingClaim(path) {
      const claim = held(claimPath(path), readClaim);
      if (claim === undefined) return undefined;
      const { kind, rules } = claim.draft;
      if (!isFiledKind(kind)) {
        refuseClaimOfUnfiledKind({
          claim: claimPath(path),
          kind,
          rules,
          cliCommit: savedCliCommit(path),
        });
      }
      return { ...claim, draft: { ...claim.draft, kind } };
    },
    writeFilingClaim(path, claim) {
      create(claimPath(path), claim);
    },
    removeFilingClaim(path) {
      remove(claimPath(path));
    },
    filedReview: (path) => held(filedPath(path), readFiled),
    writeFiledReview(path, filed) {
      create(filedPath(path), filed);
    },
  };
}
