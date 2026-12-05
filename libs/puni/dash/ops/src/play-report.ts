import { sha256 } from '@puni-monorepo/shared-workflow';

/**
 * What one run of a playbook did to one node, read from Ansible's JSON output: the names of the
 * tasks that changed (or would change, in a preview), the digest of those changes, and why the
 * run failed, when it did.
 */
export interface PlayReport {
  readonly changed: readonly string[];
  readonly digest: string;
  readonly failed?: string | undefined;
}

/** A value of Ansible's JSON output, read without trusting its shape. */
type Json = Readonly<Record<string, unknown>>;

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` as a list of JSON objects, dropping anything else. */
const objectsOf = (value: unknown): readonly Json[] =>
  Array.isArray(value) ? value.filter(isJson) : [];

/**
 * Paths of the files Ansible writes for one run, which differ every run: its `ansible-tmp-…`
 * and `ansible-local-…` directories and the files under them, and Python's `/tmp/tmp…` files.
 */
const temporaryPaths = /[^\s"'\\]*(?:ansible-(?:tmp|local)-|\/tmp\/tmp)[^\s"'\\]*/gu;

/**
 * `text` with every temporary path Ansible made replaced by `<tmp>`, so the same changes give
 * the same text in every run.
 */
export function withoutTemporaryPaths(text: string): string {
  return text.replaceAll(temporaryPaths, '<tmp>');
}

/** The diffs of `outcome` that changed: its own, or those of each changed entry of a loop. */
function diffsOf(outcome: Json): readonly unknown[] {
  const entries = objectsOf(outcome['results']);
  if (entries.length > 0) {
    return entries
      .filter((entry) => entry['changed'] === true)
      .map((entry) => entry['diff'] ?? null);
  }
  return [outcome['diff'] ?? null];
}

/** The first line of `text` that says what went wrong, or the last line when none does. */
function lastWords(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.find((line) => /ERROR|fatal/u.test(line)) ?? lines.at(-1) ?? 'no output';
}

/**
 * The {@link PlayReport} for `node` of a run of `ansible-playbook` with the JSON callback, whose
 * standard output is `stdout`, standard error `stderr`, and exit code `exitCode`. The digest is
 * the SHA-256 of the changed tasks' names and diffs, in order, with temporary paths removed; the
 * same changes give the same digest. A run that failed, could not reach the node, or gave no JSON
 * names why: the first failed task and its message, else the last words of its errors.
 */
export function readPlayReport(
  node: string,
  run: { readonly stdout: string; readonly stderr: string; readonly exitCode: number | null },
): PlayReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch {
    parsed = undefined;
  }
  if (!isJson(parsed)) {
    return {
      changed: [],
      digest: '',
      failed: `ansible-playbook exited ${String(run.exitCode)} with no report: ${lastWords(run.stderr)}`,
    };
  }
  const changes: { readonly task: string; readonly diffs: readonly unknown[] }[] = [];
  let failure: string | undefined;
  for (const play of objectsOf(parsed['plays'])) {
    for (const task of objectsOf(play['tasks'])) {
      const hosts = isJson(task['hosts']) ? task['hosts'] : {};
      const outcome = hosts[node];
      if (!isJson(outcome)) continue;
      const name = isJson(task['task']) ? String(task['task']['name']) : '(a task with no name)';
      if (outcome['changed'] === true) changes.push({ task: name, diffs: diffsOf(outcome) });
      if (
        (outcome['failed'] === true || outcome['unreachable'] === true) &&
        failure === undefined
      ) {
        const said = typeof outcome['msg'] === 'string' ? outcome['msg'] : 'no message';
        failure = `the task "${name}" failed: ${said}`;
      }
    }
  }
  if (failure === undefined && run.exitCode !== 0) {
    failure = `ansible-playbook exited ${String(run.exitCode)}: ${lastWords(run.stderr)}`;
  }
  return {
    changed: changes.map(({ task }) => task),
    digest: sha256(withoutTemporaryPaths(JSON.stringify(changes))),
    ...(failure === undefined ? {} : { failed: failure }),
  };
}

/**
 * The Ansible inventory for one node: a group named for its type, holding the node, its type as
 * `puni_node_type`, and its SSH alias as `ansible_host`.
 */
export function inventoryText(node: {
  readonly name: string;
  readonly type: string;
  readonly ssh: string;
}): string {
  return `[${node.type}]\n${node.name} puni_node_type=${node.type} ansible_host=${node.ssh}\n`;
}

/**
 * The `hostname` that `ssh -G` printed for an alias: the address SSH connects to.
 *
 * @throws naming the alias when the output has no `hostname` line.
 */
export function hostnameOf(alias: string, sshG: string): string {
  const line = sshG.split('\n').find((candidate) => candidate.startsWith('hostname '));
  if (line === undefined) throw new Error(`ssh -G ${alias} printed no hostname`);
  return line.slice('hostname '.length).trim();
}
