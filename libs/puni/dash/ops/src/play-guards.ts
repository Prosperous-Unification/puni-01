import { isAlias, isNode, isScalar, LineCounter, parseAllDocuments, visit } from 'yaml';
import { describeCause, isSyntaxError } from '@puni-monorepo/shared-failures';
import { PuniRoleConstantsNotMapping } from './failures';

/** Each runs something even in a preview, or off the node's checked SSH connection. */
const forbidden: readonly (readonly [RegExp, string])[] = [
  [
    /^\s*(?:-\s+)?(?:ansible\.(?:builtin|legacy)\.)?(?:raw|script):/u,
    'raw and script run commands Ansible cannot preview',
  ],
  [/^\s*(?:-\s+)?delegate_to:/u, 'delegate_to runs a task on another host'],
  [/^\s*(?:-\s+)?local_action:/u, 'local_action runs a task on the controller'],
  [/^\s*(?:-\s+)?connection:/u, 'connection: changes how the node is reached'],
  [
    /(?:lookup|query)\(\s*['"](?:ansible\.builtin\.)?(?:pipe|lines)['"]|with_(?:pipe|lines)\b/u,
    'a pipe or lines lookup runs a command on the controller, even in a preview',
  ],
];

// Keys whose value Ansible reads as how to reach the node, which only puni sets.
const connectionKey = /^ansible_(?:connection|host|port|user|ssh_[a-z_]+)$/u;

/** As YAML 1.1, which Ansible reads: check_mode must be the boolean true, never a template. */
function scanYaml(path: string, text: string): string | undefined {
  const lines = new LineCounter();
  const documents = parseAllDocuments(text, { version: '1.1', lineCounter: lines });
  let found: string | undefined;
  for (const document of Array.isArray(documents) ? documents : [documents]) {
    const [error] = document.errors;
    if (error !== undefined)
      return `${path}: is not valid YAML: ${describeCause(error).split('\n')[0] ?? ''}`;
    visit(document, {
      Alias(_, alias) {
        const at = `${path}:${String(lines.linePos(alias.range?.[0] ?? 0).line)}`;
        found = `${at}: a YAML alias may hide a key or value the scan cannot see; write it out`;
        return visit.BREAK;
      },
      Pair(_, pair) {
        if (isAlias(pair.key)) return undefined;
        if (!isScalar(pair.key)) {
          const at = `${path}:${String(lines.linePos(isNode(pair.key) ? (pair.key.range?.[0] ?? 0) : 0).line)}`;
          found = `${at}: a key that is not plain text cannot be scanned`;
          return visit.BREAK;
        }
        if (typeof pair.key.value !== 'string') return undefined;
        const key = pair.key.value;
        const at = `${path}:${String(lines.linePos(pair.key.range?.[0] ?? 0).line)}`;
        if (key === 'check_mode' && !(isScalar(pair.value) && pair.value.value === true)) {
          found = `${at}: check_mode set to anything but true may run a task even in a preview`;
        } else if (connectionKey.test(key)) {
          found = `${at}: ${key} changes how the node is reached, which puni sets itself`;
        }
        return found === undefined ? undefined : visit.BREAK;
      },
    });
    if (found !== undefined) return found;
  }
  return undefined;
}

export function scanPlaybooks(
  files: readonly { readonly path: string; readonly text: string }[],
): string | undefined {
  for (const { path, text } of files) {
    for (const [index, line] of text.split('\n').entries()) {
      if (/^\s*#/u.test(line)) continue;
      const broken = forbidden.find(([pattern]) => pattern.test(line));
      if (broken !== undefined) return `${path}:${String(index + 1)}: ${broken[1]}`;
    }
    if (/\.ya?ml$/u.test(path)) {
      const broken = scanYaml(path, text);
      if (broken !== undefined) return broken;
    }
  }
  return undefined;
}

const roleConstantsFile = /^roles\/[^/]+\/vars\/main\.ya?ml$/u;

/** What roles enforce (their `vars/main.yml`), which an extra var would outrank. */
export function roleConstantNames(
  files: readonly { readonly path: string; readonly text: string }[],
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const { path, text } of files) {
    if (!roleConstantsFile.test(path)) continue;
    const documents = parseAllDocuments(text, { version: '1.1' });
    const parsed: unknown = (Array.isArray(documents) ? documents : [])
      .map((document) => document.toJS() as unknown)
      .find((value) => value !== null);
    if (!isObject(parsed)) throw new PuniRoleConstantsNotMapping({ details: { path } });
    for (const name of Object.keys(parsed)) names.add(name);
  }
  return names;
}

export function refusedRoleConstant(
  file: string,
  vars: Readonly<Record<string, unknown>>,
  constants: ReadonlySet<string>,
): string | undefined {
  const set = Object.keys(vars).find((name) => constants.has(name));
  return set === undefined
    ? undefined
    : `the vars file ${file} may not be used: ${set} is a role's constant, fixed in its vars/main.yml`;
}

/** Limits an apply to the roles it lists: a test VM's repair sets it; {@link readVars} refuses it. */
export const onlyRolesVar = 'puni_only_roles';

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * No `ansible_` key at any depth, and no `{{` or `{%`: a template runs even in a preview. No
 * top-level key that outranks what puni or a play sets itself: `puni_*`, `guard_*` but
 * `guard_timeout`, a role's `*_guard_paths|units|held|tables|dynamic_sets` and its own `_*` names.
 */
export function readVars(
  file: string,
  text: string,
): { readonly vars: Readonly<Record<string, unknown>> } | { readonly refused: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return { refused: `the vars file ${file} is not JSON` };
  }
  if (!isObject(parsed)) return { refused: `the vars file ${file} is not a JSON object` };
  const problem = (value: unknown, where: string): string | undefined => {
    if (typeof value === 'string') {
      return /\{\{|\{%/u.test(value)
        ? `${where} holds a template ({{ or {%), which would run on the controller`
        : undefined;
    }
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        const found = problem(entry, `${where}[${String(index)}]`);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (!isObject(value)) return undefined;
    for (const [key, entry] of Object.entries(value)) {
      const path = where === '' ? key : `${where}.${key}`;
      if (key.startsWith('ansible_'))
        return `${path} is an Ansible setting, which puni sets itself`;
      const found = problem(entry, path);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const own = Object.keys(parsed).find(
    (key) =>
      key.startsWith('_') ||
      key.startsWith('puni_') ||
      (key.startsWith('guard_') && key !== 'guard_timeout') ||
      /_guard_(?:paths|units|held|tables|dynamic_sets)$/u.test(key),
  );
  if (own !== undefined) {
    return {
      refused: `the vars file ${file} may not be used: ${own} is set by puni or by the play itself`,
    };
  }
  const found = problem(parsed, '');
  if (found !== undefined) {
    return { refused: `the vars file ${file} may not be used: ${found}` };
  }
  return { vars: parsed };
}
