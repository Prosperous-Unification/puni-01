import { parseDocument, stringify } from 'yaml';
import { k3sServerRole } from '../nodes';

/** The name k3s gives the cluster, user and context of the kubeconfig it writes. */
const k3sDefaultName = 'default';

const sections = ['clusters', 'users', 'contexts'] as const;

type PuniKubeconfigSection = (typeof sections)[number];

/** What `readKubeconfigFailure` names: the problem, and the fix where one is known. */
export interface PuniKubeconfigReadFailure {
  readonly problem: string;
  readonly fix?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The entries of one section, or why they are not entries; never a word of their content. */
function entriesOf(
  config: Record<string, unknown>,
  section: PuniKubeconfigSection,
): readonly Record<string, unknown>[] | string {
  const entries = config[section];
  if (!Array.isArray(entries)) return `has no ${section} list`;
  if (!entries.every((entry) => isRecord(entry) && typeof entry['name'] === 'string')) {
    return `has an entry of ${section} that is not a named mapping`;
  }
  return entries as readonly Record<string, unknown>[];
}

/** The name an entry of `section` takes: `to` where it is k3s's `default` and its section takes the node's name. */
function renamedTo(
  name: unknown,
  renamed: ReadonlySet<PuniKubeconfigSection>,
  section: PuniKubeconfigSection,
  to: string,
) {
  return renamed.has(section) && name === k3sDefaultName ? to : name;
}

/**
 * The kubeconfig a node's k3s wrote, made to reach that cluster through a local forward: every
 * cluster's server becomes `https://127.0.0.1:PORT`, and the cluster, user and context k3s names
 * `default` take the node's name, so two nodes' kubeconfigs never share a name; each context that
 * named a renamed entry follows it, and the current context is the node's. The result is checked
 * to resolve: the current context names a cluster and a user it holds.
 *
 * The text holds the cluster's credentials, so a `problem` never quotes it, not even a parser's
 * excerpt of where it failed.
 */
export function rewriteKubeconfig(
  text: string,
  { port, name }: { readonly port: number; readonly name: string },
): { readonly text: string } | { readonly problem: string } {
  // A parser's message quotes the text around a fault, so only that there was one is told.
  const document = parseDocument(text);
  if (document.errors.length > 0) return { problem: 'the kubeconfig is not YAML' };
  const config: unknown = document.toJS();
  if (!isRecord(config)) return { problem: 'the kubeconfig is not a mapping' };
  const lists = new Map<PuniKubeconfigSection, readonly Record<string, unknown>[]>();
  for (const section of sections) {
    const entries = entriesOf(config, section);
    if (typeof entries === 'string') return { problem: `the kubeconfig ${entries}` };
    lists.set(section, entries);
  }
  const listOf = (section: PuniKubeconfigSection) => lists.get(section) ?? [];
  const renamed = new Set(
    sections.filter((section) => listOf(section).some((entry) => entry['name'] === k3sDefaultName)),
  );
  for (const section of sections) {
    const names = listOf(section).map((entry) => renamedTo(entry['name'], renamed, section, name));
    if (new Set(names).size !== names.length) {
      return { problem: `the kubeconfig would name two of its ${section} ${name}` };
    }
  }
  for (const entry of listOf('clusters')) {
    if (!isRecord(entry['cluster'])) {
      return { problem: 'the kubeconfig has a cluster entry with no cluster mapping' };
    }
    entry['cluster']['server'] = `https://127.0.0.1:${String(port)}`;
  }
  for (const section of sections) {
    for (const entry of listOf(section))
      entry['name'] = renamedTo(entry['name'], renamed, section, name);
  }
  for (const entry of listOf('contexts')) {
    const context = entry['context'];
    if (!isRecord(context)) {
      return { problem: 'the kubeconfig has a context entry with no context mapping' };
    }
    context['cluster'] = renamedTo(context['cluster'], renamed, 'clusters', name);
    context['user'] = renamedTo(context['user'], renamed, 'users', name);
  }
  config['current-context'] = name;
  const current = listOf('contexts').find((entry) => entry['name'] === name)?.['context'];
  if (!isRecord(current)) return { problem: `the kubeconfig has no context ${k3sDefaultName}` };
  const holds = (section: PuniKubeconfigSection, wanted: unknown) =>
    listOf(section).some((entry) => entry['name'] === wanted);
  if (!holds('clusters', current['cluster']) || !holds('users', current['user'])) {
    return { problem: `the context ${name} names a cluster or user the kubeconfig does not hold` };
  }
  return { text: stringify(config) };
}

/**
 * Why `sudo -n cat` of a node's k3s kubeconfig failed. k3s writes it readable by root alone, so
 * reading it takes sudo, and with no terminal sudo cannot ask for a password.
 */
export function readKubeconfigFailure(
  exitCode: number | null,
  stderr: string,
): PuniKubeconfigReadFailure {
  if (/a password is required|a terminal is required/u.test(stderr)) {
    return {
      problem: "sudo on the node asks for the SSH user's password",
      fix: 'give the SSH user passwordless sudo on the node, which converge, asking for no password, needs too',
    };
  }
  if (/No such file or directory/u.test(stderr)) {
    return {
      problem: 'the node has no k3s kubeconfig, so it runs no k3s server',
      fix: `name a node that holds the ${k3sServerRole} role`,
    };
  }
  const firstLine = stderr.trim().split('\n')[0] ?? '';
  const exit = exitCode === null ? 'was stopped by a signal' : `exited ${String(exitCode)}`;
  return {
    problem: `reading the kubeconfig ${exit}${firstLine === '' ? ' with no message' : `: ${firstLine}`}`,
  };
}
