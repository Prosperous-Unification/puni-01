import { sha256 } from '@puni-monorepo/shared-workflow';

/**
 * What one run of a playbook did to one node, read from Ansible's JSON output: the names of the
 * tasks that changed (or would change, in a preview); how many changed tasks Ansible's recap
 * counts; the digest of those changes; and why the run failed, when it did. A reason names only a
 * task and what kind of failure it was, never what a module printed, which can hold secrets.
 */
export interface PuniPlayReport {
  readonly changed: readonly string[];
  readonly recapChanged: number;
  readonly digest: string;
  readonly failed?: string | undefined;
}

/** What a digest covers besides the changes: the commit the playbooks came from, and the vars file. */
export interface PuniDigestInputs {
  readonly commit: string;
  readonly varsSha256: string;
}

/** A value of Ansible's JSON output, read without trusting its shape. */
type Json = Readonly<Record<string, unknown>>;

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` as a list of JSON objects, dropping anything else. */
const objectsOf = (value: unknown): readonly Json[] =>
  Array.isArray(value) ? value.filter(isJson) : [];

/**
 * The fields where Ansible writes a path of its own temporary files, which differ every run:
 * the headers of a diff, and the `src` a copy or template uploads. Nothing else is touched, so
 * a file's content always counts.
 */
const temporaryFields = new Set(['before_header', 'after_header', 'src']);

/** A path under one of Ansible's temporary directories, or Python's `/tmp/tmp…` files. */
const temporaryPath = /(?:^|\/)(?:ansible-(?:tmp|local)-[^/]*|tmp[a-z0-9_]{6,})(?:\/|$)/u;

/**
 * `value` with every known temporary field (see {@link temporaryFields}) that holds a temporary
 * path replaced by `<tmp>`, at any depth.
 */
export function withoutTemporaryPaths(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTemporaryPaths);
  if (!isJson(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      temporaryFields.has(key) && typeof entry === 'string' && temporaryPath.test(entry)
        ? '<tmp>'
        : withoutTemporaryPaths(entry),
    ]),
  );
}

/**
 * What one changed result counts for in a digest: its module's arguments as Ansible resolved
 * them, and its diff. A `no_log` result shows neither, so its censored result is hashed instead.
 */
function changeOf(outcome: Json): unknown {
  if (outcome['censored'] !== undefined) {
    return { censored: sha256(JSON.stringify(outcome)) };
  }
  const invocation = isJson(outcome['invocation']) ? outcome['invocation'] : {};
  return { args: invocation['module_args'] ?? null, diff: outcome['diff'] ?? null };
}

/** The changes of `outcome`: its own, or those of each changed entry of a loop. */
function changesOf(outcome: Json): readonly unknown[] {
  const entries = objectsOf(outcome['results']);
  if (entries.length > 0) {
    return entries.filter((entry) => entry['changed'] === true).map(changeOf);
  }
  return [changeOf(outcome)];
}

/**
 * The {@link PuniPlayReport} for `node` of a run of `ansible-playbook` with the JSON callback, whose
 * standard output is `stdout` and exit code `exitCode`. The digest is the SHA-256 of `inputs` and,
 * in order, each changed task's name, resolved module arguments and diff, with only Ansible's own
 * temporary paths removed: the same changes from the same commit and vars give the same digest,
 * and any other change gives another. The run fails when it printed no report; when the recap has
 * no line for the node, or no task ran there; when the recap's count of changed tasks is not the
 * number of changed task rows; when a task failed or could not reach the node; or when
 * `ansible-playbook` exited other than 0.
 */
export function readPlayReport(
  node: string,
  run: { readonly stdout: string; readonly exitCode: number | null },
  inputs: PuniDigestInputs,
): PuniPlayReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch {
    parsed = undefined;
  }
  const failed = (reason: string, changed: readonly string[] = [], recapChanged = 0) => ({
    changed,
    recapChanged,
    digest: '',
    failed: reason,
  });
  if (!isJson(parsed)) {
    return failed(`ansible-playbook exited ${String(run.exitCode)} without a report`);
  }
  const changes: { readonly task: string; readonly changes: readonly unknown[] }[] = [];
  let failure: string | undefined;
  let ran = 0;
  for (const play of objectsOf(parsed['plays'])) {
    for (const task of objectsOf(play['tasks'])) {
      const hosts = isJson(task['hosts']) ? task['hosts'] : {};
      const outcome = hosts[node];
      if (!isJson(outcome)) continue;
      ran += 1;
      const name = isJson(task['task']) ? String(task['task']['name']) : '(a task with no name)';
      if (outcome['changed'] === true) changes.push({ task: name, changes: changesOf(outcome) });
      if (failure === undefined && outcome['unreachable'] === true) {
        failure = `the node could not be reached at the task "${name}"`;
      } else if (failure === undefined && outcome['failed'] === true) {
        failure = `the task "${name}" failed`;
      }
    }
  }
  const names = changes.map(({ task }) => task);
  const stats = isJson(parsed['stats']) ? parsed['stats'] : {};
  const recap = stats[node];
  if (!isJson(recap)) return failed(`the report has no recap for ${node}`, names);
  const recapChanged = typeof recap['changed'] === 'number' ? recap['changed'] : Number.NaN;
  failure ??= ran === 0 ? `the report shows no task run on ${node}` : undefined;
  if (failure === undefined && recapChanged !== changes.length) {
    failure = `the recap counts ${String(recapChanged)} changed tasks on ${node}, but the task rows show ${String(changes.length)}`;
  }
  if (failure === undefined && run.exitCode !== 0) {
    failure = `ansible-playbook exited ${String(run.exitCode)}`;
  }
  if (failure !== undefined) return failed(failure, names, recapChanged);
  return {
    changed: names,
    recapChanged,
    digest: sha256(JSON.stringify(withoutTemporaryPaths({ inputs, changes }))),
  };
}

/**
 * The Ansible inventory for one node, as JSON, which Ansible's YAML inventory reads: a group
 * named for its type holding the node, with its type as `puni_node_type` and `host` as
 * `ansible_host`. Every value is a JSON string, so nothing in it is read as anything else.
 */
export function inventoryText(node: {
  readonly name: string;
  readonly type: string;
  readonly host: string;
}): string {
  return `${JSON.stringify({
    all: {
      children: {
        [node.type]: {
          hosts: { [node.name]: { puni_node_type: node.type, ansible_host: node.host } },
        },
      },
    },
  })}\n`;
}
