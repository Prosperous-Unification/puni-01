import type { PuniConvergePlayReport } from '@puni-monorepo/shared-converge';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { isSyntaxError } from '@puni-monorepo/shared-failures';

/** A reason never holds what a module printed, which can hold secrets. */
export type PuniPlayReport = Pick<
  PuniConvergePlayReport,
  'changed' | 'recapChanged' | 'digest' | 'failed'
>;

export interface PuniDigestInputs {
  readonly commit: string;
  readonly varsSha256: string;
}

type Json = Readonly<Record<string, unknown>>;

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const objectsOf = (value: unknown): readonly Json[] =>
  Array.isArray(value) ? value.filter(isJson) : [];

/** Ansible's own per-run temporary paths; nothing else is touched, so content always counts. */
const temporaryFields = new Set(['before_header', 'after_header', 'src']);

const temporaryPath = /(?:^|\/)(?:ansible-(?:tmp|local)-[^/]*|tmp[a-z0-9_]{6,})(?:\/|$)/u;

function withoutTemporaryPaths(value: unknown): unknown {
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

/** A `no_log` result shows neither, so its censored result is hashed instead. */
function changeOf(outcome: Json): unknown {
  if (outcome['censored'] !== undefined) {
    return { censored: sha256(JSON.stringify(outcome)) };
  }
  const invocation = isJson(outcome['invocation']) ? outcome['invocation'] : {};
  return {
    args: invocation['module_args'] ?? null,
    diff: outcome['diff'] ?? null,
    looped: outcome['item'] ?? null,
    // A preview's stand-in for a change it cannot make: a ping, whose echoed data says the change.
    ...(outcome['ping'] === undefined ? {} : { ping: outcome['ping'] }),
  };
}

function changesOf(outcome: Json): readonly unknown[] {
  const entries = objectsOf(outcome['results']);
  if (entries.length > 0) {
    return entries.filter((entry) => entry['changed'] === true).map(changeOf);
  }
  return [changeOf(outcome)];
}

/** Same changes, commit and vars give the same digest; any other change gives another. */
export function readPlayReport(
  node: string,
  run: { readonly stdout: string; readonly exitCode: number | null },
  inputs: PuniDigestInputs,
): PuniPlayReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (cause) {
    // A play that printed no JSON report fails below, naming what it printed.
    if (!isSyntaxError(cause)) throw cause;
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

/** Every value is a JSON string or boolean; a vars file can't set `puni_test_machine`. */
export function inventoryText(node: {
  readonly name: string;
  readonly type: string;
  readonly host: string;
  readonly test: boolean;
}): string {
  return `${JSON.stringify({
    all: {
      children: {
        [node.type]: {
          hosts: {
            [node.name]: {
              puni_node_type: node.type,
              puni_test_machine: node.test,
              ansible_host: node.host,
            },
          },
        },
      },
    },
  })}\n`;
}
