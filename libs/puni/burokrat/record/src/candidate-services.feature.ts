import {
  type PuniCheckoutFiles,
  explainDefect,
  parseFrontMatter,
  PuniRulesPinAhead,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import { judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import {
  authorOf,
  hasStatus,
  listSuperseded,
  nameRecord,
  readRecordData,
  recordDataSchemas,
  type PuniRecordRef,
  referToRecord,
  refusesRecord,
  refusesRecordValues,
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
  PuniRecordClaimsInput,
  PuniRecordCurrentInput,
  PuniRunSourceRecordInput,
  PuniRecordRequirements,
} from './contract';
import { isDeadOutcome } from './listed-record';
import { PuniCandidateGitFailed } from './failures';
import { readInput } from './record-inputs';
import { listRecords } from './record-listing';
import { readSupersessions } from './supersessions';

/** What the candidate services need: the module's requirements, and git's work. */
type CandidateRequirements = PuniRecordRequirements & {
  readonly candidateGit: PuniCandidateGitResource;
};

/** A run id that can name a directory. */
const runIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** What `work` answers; a failure it names is thrown as the call's. */
function inCall<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof PuniCandidateGitFailed) return defectCall(caught.message, caught);
    if (caught instanceof PuniRulesPinAhead) return refuseCall(caught.message, caught);
    if (refusesRecord(caught)) {
      const repair = refusesRecordValues(caught) ? 'record-values' : undefined;
      return refuseCall(caught.message, caught, repair);
    }
    const reason = explainDefect(caught);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

/** What each of `refs` says, in one order. */
function sorted(refs: readonly PuniRecordRef[]): string {
  return JSON.stringify(refs.map(({ path, digest }) => [path, digest]).toSorted());
}

/** Refuses a `run` that is no {@link runIdPattern}: it could name a worktree that is not its own. */
function judgeRunId(run: string): void {
  if (!runIdPattern.test(run)) {
    refuseCall(`the run id ${JSON.stringify(run)} cannot name a directory`);
  }
}

/**
 * The kind of record `request` files. A request that is not whole is refused, and so is a plan of
 * form 2 that says it is accepted when what it holds does not accept it.
 */
function judgeRequest({
  document,
  body,
  predecessors,
}: PuniRecordFileInput): PuniPlanningRecordKind {
  const kind = kindOf(document);
  if (kind === undefined) return refuseCall(`${document.schema} is the data of no planning record`);
  const held = readRecordData(kind, renderBody(body, document), recordDataSchemas);
  if (held.kind === 'none') return refuseCall('the body hides the data block that follows it');
  if (held.kind === 'invalid') return refuseCall(`the ${kind} ${held.problems.join('; ')}`);
  if (
    (document.schema === 'puni.plan/2' ||
      document.schema === 'puni.plan/3' ||
      document.schema === 'puni.plan/4' ||
      document.schema === 'puni.plan/5' ||
      document.schema === 'puni.plan/6') &&
    document.outcome === 'accepted'
  ) {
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

/** Whether `finding` is about the whole repository, or about one of `paths` or a directory of it. */
function concerns({ path, about = [path] }: PuniRuleFinding, paths: readonly string[]): boolean {
  return about.some(
    (named) =>
      named === '.' ||
      paths.some((own) => own === nameRecord(named) || own.startsWith(`${named}/`)),
  );
}

/** The conflicts of `judged`; where there are none, intents nobody can read are a defect. */
function conflictsOf({ conflicts, unreadable }: ReturnType<typeof listConflicts>) {
  return conflicts.length === 0 && unreadable.length > 0
    ? defectCall(`what is claimed cannot be read: ${unreadable.join('; ')}`)
    : conflicts;
}

/**
 * The services that file a run's record, each safe to repeat. They work for the records repository of the
 * pair found from the call's workspace root, and refuse a run that started with another one, or a
 * remote that is not fetched from and pushed to the one place the run started with.
 *
 * `current` lists the current records of a kind on the remote's branch, whatever the shared
 * checkout holds. `input` answers a record there that another can be made from, and `claims` why
 * plans cannot be claimed there; both judge as `file` does.
 *
 * `file` makes a commit on the remote's tip, in a private worktree made anew each time. A run's
 * record that the remote already has is answered as it is there. A record that can no longer come
 * into force is filed as a conflict, which supersedes nothing.
 *
 * `check` judges the tree of that commit, in a private worktree made anew: what is wrong with the
 * record, or with one it supersedes or was made from, blocks it. It and `publish` refuse a
 * run id that can name another directory.
 *
 * `publish` refuses what is not exactly one commit on the base. It reads the remote's tip once, and
 * pushes the commit in place of the base if that tip does not hold it. Once it is there, the
 * private worktree goes and the shared checkout is fast-forwarded if that touches nobody's work;
 * failing to do either is a note, since the record is published.
 *
 * A request that cannot be filed is thrown as `PuniServiceCallRefused`; git, a remote or a hook that fails, and
 * a repository that cannot be read, as `PuniServiceCallDefective` naming why.
 */
export function createCandidateServices({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  recordsCheck,
  candidateGit,
}: CandidateRequirements): PuniServiceTable<PuniRecordWorkflowOperations> {
  /** The rules epoch of the pair found from `root`, whose records must be `repository`. */
  const locate = (root: string, repository: PuniRecordsRepository): number => {
    const found = checkoutRegistry.locate(root);
    const records = checkoutRegistry.resolve(found, 'system-records');
    if (records.root !== repository.root) {
      const places = `${records.root}, not ${repository.root}`;
      return refuseCall(`the records repository here is ${places}, which the run started with`);
    }
    candidateGit.requireDestination(repository);
    return found.registry.rules;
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
  /** What `work` answers of the remote's branch, in a private worktree that is gone afterwards. */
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
    const conflicts = conflictsOf(listConflicts(reading, linksOf(document), wanted));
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
    const commit = candidateGit.commit(files.root, [path, ...places], `file ${path}`);
    return {
      outcome: isConflict || document.outcome === 'conflict' ? 'conflict' : 'filed',
      conflicts,
      repository,
      run,
      base,
      commit,
      record: referToRecord(nameRecord(path), files.readText(path)),
      path,
      predecessors: replaced,
      inputs: isConflict ? [] : listInputs(document),
    };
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
      // A remote set back behind the base must not get back what was taken out of it.
      if (tip !== base || candidateGit.push(repository, base, commit) === 'moved') {
        return { kind: 'moved' };
      }
      tip = commit;
    }
    const notes: string[] = [];
    const attempt = (work: () => void, todo: string): boolean => {
      try {
        work();
        return true;
      } catch (caught) {
        if (!(caught instanceof PuniCandidateGitFailed)) throw caught;
        notes.push(`${caught.message}; ${todo}`);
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
    'burokrat record input': serviceOf(
      'burokrat record input',
      (root, input: PuniRunSourceRecordInput) =>
        inCall(() => atTip(root, input, (files) => readInput(readAll(files), input))),
    ),
    'burokrat record claims': serviceOf(
      'burokrat record claims',
      (root, input: PuniRecordClaimsInput) =>
        inCall(() =>
          atTip(root, input, (files) => {
            const { claims, predecessors } = input;
            const links = { inputs: claims, claims };
            return { conflicts: conflictsOf(listConflicts(readAll(files), links, predecessors)) };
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
          const { repository, run, commit, record, predecessors, inputs } = candidate;
          locate(root, repository);
          judgeRunId(run);
          const files = open(repository, run, commit);
          const findings = recordsCheck.judge(root, files.root);
          const own = [record.path, ...predecessors, ...inputs];
          return {
            blocks: findings.filter((finding) => concerns(finding, own)),
            others: findings.filter((finding) => !concerns(finding, own)),
          };
        }),
    ),
    'burokrat record publish': serviceOf(
      'burokrat record publish',
      (root, candidate: PuniRecordCandidate) => inCall(() => publish(root, candidate)),
    ),
  };
}
