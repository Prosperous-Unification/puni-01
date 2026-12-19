import { describeCause } from '@puni-monorepo/shared-failures';
import {
  type PuniCheckoutFiles,
  explainDefect,
  isRecord,
  parseFrontMatter,
  PuniRulesPinAhead,
} from '@puni-monorepo/shared-checkout';
import { formatFinding, type PuniRuleFinding } from '@puni-monorepo/shared-failures';
import { judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import {
  authorOf,
  hasStatus,
  isMockupFilePath,
  listSuperseded,
  recordNameOf,
  readRecordData,
  recordDataSchemas,
  type PuniRecordRef,
  referToRecord,
  isRecordRefusal,
  isRecordValuesRefusal,
  slugifyTitle,
  statusOfOutcome,
  type PuniRecordCandidate,
  type PuniRecordFileInput,
  type PuniPublishOutcome,
  type PuniRecordsRepository,
} from '@puni-monorepo/shared-records';
import {
  defectCall,
  type PuniServiceTable,
  refuseCall,
  serviceOf,
} from '@puni-monorepo/shared-service';
import {
  findOwn,
  kindOf,
  linksOf,
  listInputs,
  type PuniPlanningRecordKind,
  renderBody,
  renderConflict,
} from './candidate-document';
import { listConflicts, type PuniRecordsReading } from './candidate-conflicts';
import type {
  PuniCandidateGitResource,
  PuniRecordWorkflowOperations,
  PuniRecordCurrentInput,
  PuniRecordRequirements,
} from './contract';
import { isDeadOutcome } from './listed-record';
import { PuniCandidateGitFailed } from './failures';
import { listRecords } from './record-listing';
import { readSupersessions } from './supersessions';

type CandidateRequirements = PuniRecordRequirements & {
  readonly candidateGit: PuniCandidateGitResource;
};

const runIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function inCall<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof PuniCandidateGitFailed) return defectCall(caught.message, caught);
    if (caught instanceof PuniRulesPinAhead) return refuseCall(caught.message, caught);
    if (isRecordRefusal(caught)) {
      const repair = isRecordValuesRefusal(caught) ? 'record-values' : undefined;
      return refuseCall(caught.message, caught, repair);
    }
    const reason = explainDefect(caught);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

function sorted(refs: readonly PuniRecordRef[]): string {
  return JSON.stringify(refs.map(({ path, digest }) => [path, digest]).toSorted());
}

/** A run id that is no {@link runIdPattern} could name a worktree that is not its own. */
function judgeRunId(run: string): void {
  if (!runIdPattern.test(run)) {
    refuseCall(`the run id ${JSON.stringify(run)} cannot name a directory`);
  }
}

/** Refused before anything is written, so a filing writes nowhere but where its mockup goes. */
function judgeFiles({ files = [] }: PuniRecordFileInput): void {
  const paths = files.map(({ path }) => path);
  const strange = paths.find((path) => !isMockupFilePath(path));
  if (strange !== undefined) {
    refuseCall(
      `${JSON.stringify(strange)} is no file of a mockup: dash/mockups/, a digest of 64 hex characters, then plain segments`,
    );
  }
  const twice = paths.find((path, index) => paths.indexOf(path) !== index);
  if (twice !== undefined) refuseCall(`the file ${twice} is given twice`);
}

function judgeRequest(request: PuniRecordFileInput): PuniPlanningRecordKind {
  const { document, body, predecessors } = request;
  judgeFiles(request);
  const kind = kindOf(document);
  if (kind === undefined) return refuseCall(`${document.schema} is the data of no planning record`);
  const held = readRecordData(kind, renderBody(body, document), recordDataSchemas);
  if (held.kind === 'none') return refuseCall('the body hides the data block that follows it');
  if (held.kind === 'invalid') return refuseCall(`the ${kind} ${held.problems.join('; ')}`);
  if (isRecord(held.document) && held.document['outcome'] === 'draft')
    return refuseCall('the plan is a draft without an ended workflow run');
  if (document.outcome === 'accepted') {
    const problem = judgeForm2Acceptance(document);
    if (problem !== undefined) refuseCall(`the plan is not accepted by what it holds: ${problem}`);
  }
  judgeRunId(document.run.id);
  const { supersedes } = linksOf(document);
  if (supersedes !== undefined && sorted(supersedes) !== sorted(predecessors)) {
    return refuseCall(`the predecessors are not the records the ${kind} says it supersedes`);
  }
  return kind;
}

function concerns({ path, about = [path] }: PuniRuleFinding, paths: readonly string[]): boolean {
  return about.some(
    (named) =>
      named === '.' ||
      paths.some((own) => own === recordNameOf(named) || own.startsWith(`${named}/`)),
  );
}

/** Each is safe to repeat; after a push, failing to clean up is a note: the record is published. */
export function createCandidateServices({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  recordsCheck,
  candidateGit,
}: CandidateRequirements): PuniServiceTable<PuniRecordWorkflowOperations> {
  const locate = (root: string, repository: PuniRecordsRepository): number => {
    const found = checkoutRegistry.locate(root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    if (records.root !== repository.root) {
      const places = `${records.root}, not ${repository.root}`;
      return refuseCall(`the records repository here is ${places}, which the run started with`);
    }
    candidateGit.requireDestination(repository);
    return found.registry.rulesVersion;
  };
  const open = (repository: PuniRecordsRepository, run: string, commit: string) =>
    checkoutFiles.open(candidateGit.open(repository, run, commit), 'system-records');

  const readAll = (files: PuniCheckoutFiles): PuniRecordsReading => {
    const records = recordsCatalog
      .list(files)
      .map((record) => ({ file: record, text: files.readText(record.path) }));
    const { superseded } = readSupersessions(
      records.map(({ file, text }) => ({ path: file.name, text, isListed: false })),
    );
    return { records, superseded };
  };
  const atTip = <Answer>(
    root: string,
    { repository, run }: { readonly repository: PuniRecordsRepository; readonly run: string },
    work: (files: PuniCheckoutFiles) => Answer,
  ): Answer => {
    locate(root, repository);
    judgeRunId(run);
    const files = open(repository, run, candidateGit.fetchTip(repository));
    try {
      return work(files);
    } finally {
      candidateGit.close(repository, run);
    }
  };

  /** The paths an idea carried out leaves and takes as it moves to `040-completed`. */
  const completeIdeas = (
    files: PuniCheckoutFiles,
    { completes = [] }: PuniRecordFileInput,
    author: string,
  ): readonly string[] =>
    completes.flatMap(({ path }) => {
      if (recordsCatalog.locate(files, path)?.kind !== 'idea') {
        return refuseCall(`${path} is no idea, so a filed record cannot carry it out`);
      }
      const moved = recordsCatalog.changeStatus(files, {
        record: path,
        status: '040-completed',
        author,
      });
      return [moved.from, moved.path];
    });

  /** The paths of a mockup's files, written where they are named. */
  const writeFiles = (worktree: string, { files = [] }: PuniRecordFileInput): readonly string[] =>
    files.map(({ path, text }) => {
      candidateGit.writeFile(worktree, path, text);
      return path;
    });

  const file = (
    root: string,
    request: PuniRecordFileInput,
    author: string,
  ): PuniRecordCandidate => {
    const { repository, document, predecessors, body, title, topics, summary, date } = request;
    const rules = locate(root, repository);
    const kind = judgeRequest(request);
    const run = document.run.id;
    const base = candidateGit.fetchTip(repository);
    const files = open(repository, run, base);
    const reading = readAll(files);
    const { records } = reading;

    const own = findOwn(records, kind, request);
    if (own !== undefined) {
      const { file: held, text } = own.record;
      if (!own.same)
        return refuseCall(`the run ${run} already filed ${held.path} with other content`);
      const frontMatter = parseFrontMatter(text);
      const fields = 'fields' in frontMatter ? frontMatter.fields : [];
      const isConflict = own.held['outcome'] === 'conflict';
      return {
        outcome: isConflict ? 'conflict' : 'filed',
        conflicts: isConflict ? [String(own.held['reason'])] : [],
        repository,
        run,
        base,
        commit: base,
        record: referToRecord(held.name, text),
        path: held.path,
        predecessors: fields.flatMap(({ key, value }) =>
          key === 'supersedes' ? listSuperseded(value) : [],
        ),
        inputs: isConflict ? [] : listInputs(document),
      };
    }

    const isDead = isDeadOutcome(document.outcome);
    const wanted = isDead ? [] : predecessors;
    const conflicts = listConflicts(reading, linksOf(document), wanted);
    const isConflict = conflicts.length > 0;
    const replaced = isConflict ? [] : wanted.map(({ path }) => path);
    const path = recordsCatalog.file(files, {
      kind,
      title,
      date,
      suffix: slugifyTitle(run.slice(0, 8)),
      topics,
      summary,
      commit: request.commit,
      rules,
      ...(hasStatus(rules)
        ? {
            status: statusOfOutcome(isConflict ? 'conflict' : document.outcome),
            createdAt: request.at === undefined ? undefined : new Date(request.at),
          }
        : {}),
      author,
      body: isConflict ? renderConflict(request, conflicts) : renderBody(body, document),
      supersedes: replaced.length === 0 ? undefined : replaced.join(', '),
    });
    const places = replaced.map((name) => recordsCatalog.locate(files, name)?.path ?? name);
    const isKept = !isDead && !isConflict;
    const completed = isKept ? completeIdeas(files, request, author) : [];
    const mockup = isKept ? writeFiles(files.root, request) : [];
    const paths = [path, ...places, ...completed, ...mockup];
    const commit = candidateGit.commit(files.root, paths, `file ${path}`, { run });
    return {
      outcome: isConflict || document.outcome === 'conflict' ? 'conflict' : 'filed',
      conflicts,
      repository,
      run,
      base,
      commit,
      record: referToRecord(recordNameOf(path), files.readText(path)),
      path,
      predecessors: replaced,
      inputs: isConflict ? [] : listInputs(document),
    };
  };

  const judgeCandidate = (root: string, candidate: PuniRecordCandidate) => {
    const { repository, run, commit, base, record, predecessors, inputs } = candidate;
    const files = open(repository, run, commit);
    const findings = recordsCheck.judge(root, files.root);
    const own = [record.path, ...predecessors, ...inputs];
    const blocks = findings.filter((finding) => concerns(finding, own));
    const others = findings.filter((finding) => !concerns(finding, own));
    if (commit === base) return { blocks, others };
    const history = recordsCheck.judge(root, files.root, { base, head: commit });
    if (others.length === 0) return { blocks: [...blocks, ...history], others };
    const previous = open(repository, run, base);
    const inherited = new Set(recordsCheck.judge(root, previous.root).map(formatFinding));
    const kept = others.filter((finding) => inherited.has(formatFinding(finding)));
    const introduced = others.filter((finding) => !inherited.has(formatFinding(finding)));
    open(repository, run, commit);
    return { blocks: [...blocks, ...history, ...introduced], others: kept };
  };

  const publish = (root: string, candidate: PuniRecordCandidate): PuniPublishOutcome => {
    const { repository, commit, base, run } = candidate;
    locate(root, repository);
    judgeRunId(run);
    let tip = candidateGit.fetchTip(repository);
    // A record the remote already had is a candidate without a commit of its own.
    if (commit !== base && !candidateGit.isNextAfter(repository, base, commit)) {
      return refuseCall(`the candidate ${commit} is not exactly one commit on ${base}`);
    }
    if (!candidateGit.holds(repository, tip, commit)) {
      // Do not restore diverged history or push findings found in the exact candidate.
      if (tip !== base) return { kind: 'moved' };
      const { blocks } = judgeCandidate(root, candidate);
      if (blocks.length > 0) return refuseCall(blocks.map(formatFinding).join('\n'));
      if (candidateGit.push(repository, base, commit) === 'moved') return { kind: 'moved' };
      tip = commit;
    }
    const notes: string[] = [];
    const attempt = (work: () => void, todo: string): boolean => {
      try {
        work();
        return true;
      } catch (caught) {
        if (!(caught instanceof PuniCandidateGitFailed)) throw caught;
        notes.push(`${describeCause(caught)}; ${todo}`);
        return false;
      }
    };
    attempt(() => {
      candidateGit.close(repository, run);
    }, 'remove it yourself');
    const isForwarded = attempt(() => {
      candidateGit.forward(repository, tip);
    }, 'pull it yourself');
    const { branch } = repository;
    const checkout = isForwarded ? 'forwarded' : 'kept';
    return { kind: 'published', commit, branch, checkout, notes };
  };

  return {
    'burokrat record current': serviceOf(
      'burokrat record current',
      (root, input: PuniRecordCurrentInput) =>
        inCall(() =>
          atTip(root, input, (files) => {
            const wanted = { kind: input.kind, current: true };
            return listRecords(recordsCatalog, files, recordDataSchemas, wanted);
          }),
        ),
    ),
    'burokrat record file': {
      name: 'burokrat record file',
      run: ({ input, env }) =>
        Promise.resolve().then(() => ({
          output: inCall(() => file(env.workspace.root, input, authorOf(env))),
        })),
    },
    'burokrat record check': serviceOf(
      'burokrat record check',
      (root, candidate: PuniRecordCandidate) =>
        inCall(() => {
          locate(root, candidate.repository);
          judgeRunId(candidate.run);
          return judgeCandidate(root, candidate);
        }),
    ),
    'burokrat record publish': serviceOf(
      'burokrat record publish',
      (root, candidate: PuniRecordCandidate) => inCall(() => publish(root, candidate)),
    ),
  };
}
