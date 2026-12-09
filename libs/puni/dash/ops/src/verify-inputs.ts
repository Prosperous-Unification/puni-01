import { parse } from 'yaml';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { inventoryLists } from './verify-report';
import type { PuniCaseFile } from './verify-cases';

/**
 * The roles a type's playbook runs, in its order: those under `roles:`, and each an
 * `include_role` or `import_role` names, a `{{ item }}` name standing for each of its loop's.
 */
export function playbookRoles(text: string): readonly string[] {
  const found: string[] = [];
  const add = (name: unknown) => {
    if (typeof name === 'string' && !found.includes(name)) found.push(name);
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry);
      return;
    }
    if (!isRecord(value)) return;
    const roles = value['roles'];
    if (Array.isArray(roles)) {
      for (const role of roles) add(isRecord(role) ? (role['role'] ?? role['name']) : role);
    }
    for (const module of [
      'ansible.builtin.include_role',
      'ansible.builtin.import_role',
      'include_role',
      'import_role',
    ]) {
      const args = value[module];
      if (!isRecord(args)) continue;
      const name = args['name'];
      const loop = value['loop'];
      if (typeof name === 'string' && /^\{\{\s*item\s*\}\}$/u.test(name) && Array.isArray(loop)) {
        for (const each of loop) add(each);
      } else {
        add(name);
      }
    }
    for (const entry of Object.values(value)) walk(entry);
  };
  walk(parse(text, { version: '1.1' }));
  return found;
}

/** The first play's own `vars`, their templates kept for the verify play to fill. */
export function playbookVars(text: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = parse(text, { version: '1.1' });
  const play: unknown = Array.isArray(parsed) ? (parsed as readonly unknown[])[0] : undefined;
  return isRecord(play) && isRecord(play['vars']) ? play['vars'] : {};
}

/**
 * The verify play's extra vars: the case file's cases and lists, templates kept, and the files
 * that fill them as the type's play would: its roles' defaults, its own vars, its roles'
 * constants. Paths are as the controller sees the tree, under /work.
 */
export function verifyExtraVars(
  file: PuniCaseFile,
  roleFiles: { readonly defaults: readonly string[]; readonly vars: readonly string[] },
  playVarsFile: string,
): Readonly<Record<string, unknown>> {
  const { inventory } = file;
  const lists: Readonly<Record<(typeof inventoryLists)[number], unknown>> = {
    listening: inventory.listening,
    services: inventory.services,
    users: inventory.users,
    authorized_keys: inventory.authorizedKeys,
    nft_tables: inventory.nftTables,
    packages: inventory.packages,
  };
  return {
    verify_cases: file.cases.map(({ id, probe, expect }) => ({ id, probe, expect })),
    verify_inventory: Object.fromEntries(inventoryLists.map((list) => [list, lists[list]])),
    verify_role_files: roleFiles,
    verify_play_vars_file: playVarsFile,
  };
}

/** The only modules the verify play may run: each reads, and the command module only with changed_when: false. */
const readOnlyModules: readonly string[] = [
  'ansible.builtin.include_vars',
  'ansible.builtin.setup',
  'ansible.builtin.debug',
  'ansible.builtin.set_fact',
  'ansible.builtin.stat',
  'ansible.builtin.slurp',
  'ansible.builtin.getent',
  'ansible.builtin.command',
];

/** The keywords a verify task may carry beside its one module. */
const taskKeywords: ReadonlySet<string> = new Set([
  'name',
  'loop',
  'loop_control',
  'vars',
  'register',
  'when',
  'become',
  'changed_when',
  'failed_when',
  'ignore_errors',
  'no_log',
]);

/** The keys a verify play may have: no roles, handlers or tasks outside `tasks`. */
const playKeys: ReadonlySet<string> = new Set([
  'name',
  'hosts',
  'become',
  'gather_facts',
  'gather_subset',
  'vars',
  'tasks',
]);

/**
 * Why a commit's verify play could change a node, or undefined when it only reads: each play holds
 * tasks alone, each task runs one module of {@link readOnlyModules}, and each command task says
 * `changed_when: false`. Verify runs the play in normal mode, so it refuses any other.
 */
export function verifyPlayProblem(text: string): string | undefined {
  const parsed: unknown = parse(text, { version: '1.1' });
  if (!Array.isArray(parsed)) return 'it is not a list of plays';
  for (const play of parsed) {
    if (!isRecord(play)) return 'it holds a play that is not a mapping';
    const name = typeof play['name'] === 'string' ? play['name'] : '(unnamed)';
    const extra = Object.keys(play).find((key) => !playKeys.has(key));
    if (extra !== undefined) return `its play "${name}" holds ${extra}, which verify does not run`;
    const tasks = play['tasks'] ?? [];
    if (!Array.isArray(tasks)) return `its play "${name}" holds tasks that are not a list`;
    for (const task of tasks) {
      if (!isRecord(task)) return `its play "${name}" holds a task that is not a mapping`;
      const called = typeof task['name'] === 'string' ? task['name'] : '(unnamed)';
      const modules = Object.keys(task).filter((key) => !taskKeywords.has(key));
      const unread = modules.find((module) => !readOnlyModules.includes(module));
      if (unread !== undefined) {
        return `the task "${called}" runs ${unread}, which may change the node`;
      }
      if (modules.length !== 1) return `the task "${called}" names no one module`;
      if (modules[0] === 'ansible.builtin.command' && task['changed_when'] !== false) {
        return `the task "${called}" runs a command without changed_when: false`;
      }
    }
  }
  return undefined;
}

/** The variables verify sets itself, which a vars file may not: its own, and its play's. */
const verifyOwnVars: ReadonlySet<string> = new Set([
  'verify_versions',
  'verify_cases',
  'verify_inventory',
  'verify_role_files',
  'verify_play_vars_file',
]);

/** Why a vars file may not be given to verify, or undefined: it may not set verify's own vars. */
export function verifyVarsProblem(vars: Readonly<Record<string, unknown>>): string | undefined {
  const taken = Object.keys(vars).find(
    (name) => verifyOwnVars.has(name) || name.startsWith('__verify'),
  );
  return taken === undefined ? undefined : `the vars file sets ${taken}, which verify sets itself`;
}
